// Vision smoke: Dust header + image → Sand3D program. Usage: node vision-smoke.mjs <img> [prompt]
import { readFileSync } from 'node:fs'

const img = readFileSync(process.argv[2]).toString('base64')
const header = '{"task":"generate","lang":"sand3d","version":"1.x.x","form":"parts","joints":false}'
const prompt = process.argv[3] ?? 'reproduce this object'

const payload = {
  messages: [
    { role: 'system', content: 'You are a Sandflow 3D model.' },
    {
      role: 'user',
      content: [
        { type: 'text', text: `${header}\n\n${prompt}` },
        { type: 'image_url', image_url: { url: `data:image/png;base64,${img}` } },
      ],
    },
  ],
  max_tokens: 1200,
  temperature: 0,
}

const t0 = Date.now()
const res = await fetch('http://127.0.0.1:8080/v1/chat/completions', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(payload),
})
const j = await res.json()
const content = j.choices?.[0]?.message?.content ?? JSON.stringify(j, null, 2)
console.log(content)
console.log('---', JSON.stringify({ ms: Date.now() - t0, usage: j.usage, finish: j.choices?.[0]?.finish_reason }))