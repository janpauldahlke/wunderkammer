/**
 * Embedded SQLite Kitbox Vault (`vault.db`) powered by Node 24's built-in `node:sqlite`.
 *
 * Zero sidecar. Zero native C++ npm dependencies. WAL-mode atomic ACID transactions.
 * Stores:
 * - `assets`: indexed Sand3D Musterstück metadata (auto-migrated from legacy index.json on first open)
 * - `actions`: live sealed `wk.action.v1` Motion Clips (indexed by slug, rig_family, rig_fingerprint, tags)
 * - `action_versions`: immutable content-addressed archive keyed by `clip_sha256` (zero shadow staleness!)
 */
import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import {
  ACTION_SCHEMA_VERSION,
  summarizeActionClip,
  verifyClipSeal,
  type ActionClipEnvelope,
  type ActionClipSummary,
} from './action.ts'
import type { KitboxAssetMeta, KitboxBboxMm } from './store.ts'

export interface VaultQueryInput {
  kind?: 'assets' | 'actions' | 'all'
  text?: string
  tag?: string
  rigFamily?: string
  rigFingerprint?: string
  joint?: string
  minDurationS?: number
  maxDurationS?: number
  limit?: number
}

export interface VaultQueryResult {
  assets: KitboxAssetMeta[]
  actions: ActionClipSummary[]
  totals: { assets: number; actions: number; actionVersions: number }
}

export class KitboxVaultDb {
  readonly dbPath: string
  private readonly rootDir: string
  private db: DatabaseSync | null = null

  constructor(rootDir: string) {
    this.rootDir = rootDir
    this.dbPath = join(rootDir, 'vault.db')
  }

  private open(): DatabaseSync {
    if (this.db) return this.db
    mkdirSync(this.rootDir, { recursive: true })
    const db = new DatabaseSync(this.dbPath)
    // Set busy_timeout BEFORE WAL/schema/migration so contended startup waits cleanly
    db.exec('PRAGMA busy_timeout = 5000;')
    db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = NORMAL;

      CREATE TABLE IF NOT EXISTS vault_meta (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS assets (
        slug TEXT PRIMARY KEY,
        entry_def TEXT NOT NULL,
        defs_json TEXT NOT NULL,
        tags_json TEXT NOT NULL,
        notes TEXT,
        bbox_json TEXT,
        chars INTEGER NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS actions (
        slug TEXT PRIMARY KEY,
        schema_version TEXT NOT NULL,
        rig_family TEXT NOT NULL,
        rig_fingerprint TEXT,
        source_sha256 TEXT NOT NULL,
        clip_sha256 TEXT NOT NULL,
        duration_s REAL NOT NULL,
        sample_hz REAL,
        channel_count INTEGER NOT NULL,
        keyframe_count INTEGER NOT NULL,
        tags_json TEXT NOT NULL,
        notes TEXT,
        segments_json TEXT,
        channels_json TEXT NOT NULL,
        roles_json TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_actions_rig_family ON actions(rig_family);
      CREATE INDEX IF NOT EXISTS idx_actions_rig_fp ON actions(rig_fingerprint);
      CREATE INDEX IF NOT EXISTS idx_actions_clip_sha ON actions(clip_sha256);

      CREATE TABLE IF NOT EXISTS action_versions (
        clip_sha256 TEXT PRIMARY KEY,
        slug TEXT NOT NULL,
        rig_family TEXT NOT NULL,
        rig_fingerprint TEXT,
        envelope_json TEXT NOT NULL,
        sealed_at TEXT NOT NULL
      );
    `)
    this.db = db
    this.migrateLegacyIndexIfNeeded(db)
    return db
  }

  private migrateLegacyIndexIfNeeded(db: DatabaseSync): void {
    const fast = db
      .prepare("SELECT value FROM vault_meta WHERE key = 'legacy_migrated'")
      .get() as { value: string } | undefined
    if (fast?.value === '1') return

    const legacyPath = join(this.rootDir, 'index.json')
    db.exec('BEGIN IMMEDIATE')
    try {
      const inTx = db
        .prepare("SELECT value FROM vault_meta WHERE key = 'legacy_migrated'")
        .get() as { value: string } | undefined
      if (inTx?.value === '1') {
        db.exec('COMMIT')
        return
      }
      if (existsSync(legacyPath)) {
        try {
          const raw = readFileSync(legacyPath, 'utf8')
          const parsed = JSON.parse(raw) as { version?: number; assets?: Record<string, KitboxAssetMeta> }
          if (parsed && parsed.assets && typeof parsed.assets === 'object') {
            const stmt = db.prepare(`
              INSERT OR IGNORE INTO assets (slug, entry_def, defs_json, tags_json, notes, bbox_json, chars, updated_at)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            `)
            for (const a of Object.values(parsed.assets)) {
              if (!a || typeof a.slug !== 'string') continue
              stmt.run(
                a.slug,
                a.entryDef ?? 'scene',
                JSON.stringify(a.defs ?? []),
                JSON.stringify(a.tags ?? []),
                a.notes ?? null,
                a.bboxMm ? JSON.stringify(a.bboxMm) : null,
                Number(a.chars ?? 0),
                a.updatedAt ?? new Date().toISOString(),
              )
            }
          }
        } catch {
          /* ignore corrupt legacy index on startup, still mark migrated so it never loops */
        }
      }
      db.prepare("INSERT OR REPLACE INTO vault_meta (key, value) VALUES ('legacy_migrated', '1')").run()
      db.exec('COMMIT')
    } catch (err) {
      db.exec('ROLLBACK')
      throw err
    }
  }

  close(): void {
    if (this.db) {
      try {
        this.db.close()
      } catch {
        /* ignore */
      }
      this.db = null
    }
  }

  private rowToAsset(r: Record<string, unknown>): KitboxAssetMeta {
    const bboxRaw = typeof r.bbox_json === 'string' && r.bbox_json ? (JSON.parse(r.bbox_json) as KitboxBboxMm) : undefined
    return {
      slug: String(r.slug),
      entryDef: String(r.entry_def),
      defs: JSON.parse(String(r.defs_json || '[]')) as string[],
      tags: JSON.parse(String(r.tags_json || '[]')) as string[],
      ...(typeof r.notes === 'string' && r.notes ? { notes: r.notes } : {}),
      ...(bboxRaw ? { bboxMm: bboxRaw } : {}),
      chars: Number(r.chars ?? 0),
      updatedAt: String(r.updated_at),
    }
  }

  private rowToAction(r: Record<string, unknown>): ActionClipEnvelope {
    const roles = typeof r.roles_json === 'string' && r.roles_json ? JSON.parse(r.roles_json) : undefined
    const segments = typeof r.segments_json === 'string' && r.segments_json ? JSON.parse(r.segments_json) : undefined
    return {
      schema: ACTION_SCHEMA_VERSION,
      slug: String(r.slug),
      rigFamily: String(r.rig_family),
      rigFingerprint: typeof r.rig_fingerprint === 'string' && r.rig_fingerprint ? r.rig_fingerprint : null,
      sourceSha256: String(r.source_sha256),
      clipSha256: String(r.clip_sha256),
      durationS: Number(r.duration_s),
      sampleHz: typeof r.sample_hz === 'number' ? r.sample_hz : null,
      channelCount: Number(r.channel_count),
      keyframeCount: Number(r.keyframe_count),
      channels: JSON.parse(String(r.channels_json || '{}')),
      ...(roles ? { roles } : {}),
      ...(segments ? { segments } : {}),
      tags: JSON.parse(String(r.tags_json || '[]')),
      ...(typeof r.notes === 'string' && r.notes ? { notes: r.notes } : {}),
      createdAt: String(r.created_at),
      updatedAt: String(r.updated_at),
    }
  }

  // ------------------------------------------------------------------ Assets

  upsertAsset(meta: KitboxAssetMeta): void {
    const db = this.open()
    db.prepare(`
      INSERT OR REPLACE INTO assets (slug, entry_def, defs_json, tags_json, notes, bbox_json, chars, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      meta.slug,
      meta.entryDef,
      JSON.stringify(meta.defs),
      JSON.stringify(meta.tags),
      meta.notes ?? null,
      meta.bboxMm ? JSON.stringify(meta.bboxMm) : null,
      meta.chars,
      meta.updatedAt,
    )
  }

  getAsset(slug: string): KitboxAssetMeta | null {
    const db = this.open()
    const row = db.prepare('SELECT * FROM assets WHERE slug = ?').get(slug) as Record<string, unknown> | undefined
    return row ? this.rowToAsset(row) : null
  }

  listAssets(): KitboxAssetMeta[] {
    const db = this.open()
    const rows = db.prepare('SELECT * FROM assets ORDER BY slug ASC').all() as Array<Record<string, unknown>>
    return rows.map((r) => this.rowToAsset(r))
  }

  deleteAsset(slug: string): boolean {
    const db = this.open()
    const res = db.prepare('DELETE FROM assets WHERE slug = ?').run(slug)
    return Number(res.changes ?? 0) > 0
  }

  // ----------------------------------------------------------------- Actions

  saveAction(clip: ActionClipEnvelope): ActionClipSummary {
    const check = verifyClipSeal(clip)
    if (!check.ok) {
      throw new Error(`kitbox vault: refusing to save unsealed action "${clip.slug}" (expected ${check.expected}, got ${check.actual})`)
    }
    const db = this.open()
    const existing = db.prepare('SELECT created_at FROM actions WHERE slug = ?').get(clip.slug) as
      | { created_at: string }
      | undefined
    const createdAt = existing?.created_at ?? clip.createdAt
    const stamped: ActionClipEnvelope = { ...clip, createdAt }

    db.exec('BEGIN')
    try {
      db.prepare(`
        INSERT OR REPLACE INTO actions (
          slug, schema_version, rig_family, rig_fingerprint, source_sha256, clip_sha256,
          duration_s, sample_hz, channel_count, keyframe_count, tags_json, notes,
          segments_json, channels_json, roles_json, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        stamped.slug,
        stamped.schema,
        stamped.rigFamily,
        stamped.rigFingerprint ?? null,
        stamped.sourceSha256,
        stamped.clipSha256,
        stamped.durationS,
        stamped.sampleHz ?? null,
        stamped.channelCount,
        stamped.keyframeCount,
        JSON.stringify(stamped.tags),
        stamped.notes ?? null,
        stamped.segments ? JSON.stringify(stamped.segments) : null,
        JSON.stringify(stamped.channels),
        stamped.roles ? JSON.stringify(stamped.roles) : null,
        stamped.createdAt,
        stamped.updatedAt,
      )

      // Immutable content-addressed archive so pinned clipSha256 references NEVER break on re-import
      db.prepare(`
        INSERT OR IGNORE INTO action_versions (clip_sha256, slug, rig_family, rig_fingerprint, envelope_json, sealed_at)
        VALUES (?, ?, ?, ?, ?, ?)
      `).run(
        stamped.clipSha256,
        stamped.slug,
        stamped.rigFamily,
        stamped.rigFingerprint ?? null,
        JSON.stringify(stamped),
        stamped.updatedAt,
      )
      db.exec('COMMIT')
    } catch (err) {
      db.exec('ROLLBACK')
      throw err
    }

    return summarizeActionClip(stamped)
  }

  /** Fetch a sealed action clip by slug, OR by immutable `clipSha256` hash (exact or >=8-char hex prefix). */
  getAction(slugOrHash: string, pinnedHash?: string): ActionClipEnvelope | null {
    const db = this.open()
    const hashNeedle = pinnedHash?.trim().toLowerCase()
    if (hashNeedle) {
      const exact = db
        .prepare('SELECT envelope_json FROM action_versions WHERE clip_sha256 = ?')
        .get(hashNeedle) as { envelope_json: string } | undefined
      if (exact) return JSON.parse(exact.envelope_json) as ActionClipEnvelope
      if (hashNeedle.length >= 8 && /^[0-9a-f]+$/.test(hashNeedle)) {
        const pref = db
          .prepare('SELECT envelope_json FROM action_versions WHERE clip_sha256 LIKE ? LIMIT 1')
          .get(`${hashNeedle}%`) as { envelope_json: string } | undefined
        if (pref) return JSON.parse(pref.envelope_json) as ActionClipEnvelope
      }
      return null
    }

    const key = slugOrHash.trim()
    if (!key) return null
    const bySlug = db.prepare('SELECT * FROM actions WHERE slug = ?').get(key) as Record<string, unknown> | undefined
    if (bySlug) return this.rowToAction(bySlug)

    const low = key.toLowerCase()
    if (/^[0-9a-f]{8,64}$/.test(low)) {
      const byHash = db
        .prepare('SELECT envelope_json FROM action_versions WHERE clip_sha256 LIKE ? LIMIT 1')
        .get(`${low}%`) as { envelope_json: string } | undefined
      if (byHash) return JSON.parse(byHash.envelope_json) as ActionClipEnvelope
    }
    return null
  }

  listActions(opts?: { rigFamily?: string; tag?: string }): ActionClipSummary[] {
    const db = this.open()
    const rows = db.prepare('SELECT * FROM actions ORDER BY slug ASC').all() as Array<Record<string, unknown>>
    const cleanTag = opts?.tag?.trim().toLowerCase()
    const cleanRig = opts?.rigFamily?.trim().toLowerCase()
    return rows
      .map((r) => summarizeActionClip(this.rowToAction(r)))
      .filter((s) => (!cleanTag ? true : s.tags.includes(cleanTag)))
      .filter((s) => (!cleanRig ? true : s.rigFamily.toLowerCase().includes(cleanRig)))
  }

  deleteAction(slug: string): boolean {
    const db = this.open()
    const res = db.prepare('DELETE FROM actions WHERE slug = ?').run(slug)
    return Number(res.changes ?? 0) > 0
  }

  // --------------------------------------------------- Safe Parameterized Query

  query(input: VaultQueryInput = {}): VaultQueryResult {
    const db = this.open()
    const kind = input.kind ?? 'all'
    const limit = Math.max(1, Math.min(100, Math.trunc(input.limit ?? 30)))
    const text = input.text?.trim().toLowerCase() || ''
    const tag = input.tag?.trim().toLowerCase() || ''
    const rigFamily = input.rigFamily?.trim().toLowerCase() || ''
    const rigFp = input.rigFingerprint?.trim().toLowerCase() || ''
    const joint = input.joint?.trim().toLowerCase() || ''

    const totalAssets = Number((db.prepare('SELECT COUNT(*) AS n FROM assets').get() as { n: number })?.n ?? 0)
    const totalActions = Number((db.prepare('SELECT COUNT(*) AS n FROM actions').get() as { n: number })?.n ?? 0)
    const totalVersions = Number((db.prepare('SELECT COUNT(*) AS n FROM action_versions').get() as { n: number })?.n ?? 0)

    let assets: KitboxAssetMeta[] = []
    if (kind === 'assets' || kind === 'all') {
      assets = this.listAssets()
        .filter((a) => (!tag ? true : a.tags.includes(tag)))
        .filter((a) => {
          if (!text) return true
          return (
            a.slug.toLowerCase().includes(text) ||
            (a.notes ?? '').toLowerCase().includes(text) ||
            a.tags.some((t) => t.includes(text)) ||
            a.defs.some((d) => d.toLowerCase().includes(text))
          )
        })
        .slice(0, limit)
    }

    let actions: ActionClipSummary[] = []
    if (kind === 'actions' || kind === 'all') {
      actions = this.listActions()
        .filter((c) => (!tag ? true : c.tags.includes(tag)))
        .filter((c) => (!rigFamily ? true : c.rigFamily.toLowerCase().includes(rigFamily)))
        .filter((c) => (!rigFp ? true : (c.rigFingerprint ?? '').toLowerCase().startsWith(rigFp)))
        .filter((c) => (!joint ? true : c.channelNames.some((cn) => cn.toLowerCase().includes(joint))))
        .filter((c) => (typeof input.minDurationS === 'number' ? c.durationS >= input.minDurationS : true))
        .filter((c) => (typeof input.maxDurationS === 'number' ? c.durationS <= input.maxDurationS : true))
        .filter((c) => {
          if (!text) return true
          return (
            c.slug.toLowerCase().includes(text) ||
            c.rigFamily.toLowerCase().includes(text) ||
            (c.notes ?? '').toLowerCase().includes(text) ||
            c.tags.some((t) => t.includes(text)) ||
            (c.segments ?? []).some((s) => s.label.toLowerCase().includes(text))
          )
        })
        .slice(0, limit)
    }

    return {
      assets,
      actions,
      totals: { assets: totalAssets, actions: totalActions, actionVersions: totalVersions },
    }
  }
}
