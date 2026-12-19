# dsh-reel

Live diorama choreography & cinematography layer for Wunderkammer Studio.

- **Zero-bloat playback:** Geometry stays immutable in `asset.glb`. Motion lives in tiny named reel JSON files (`reels/<name>.json`, e.g. `idle`, `trailer`) stored alongside each scene.
- **7 closed-schema tools:** `reel_api`, `reel_cast`, `reel_direct`, `reel_camera`, `reel_check`, `reel_clone`, `reel_preview`.
- **Articulated dance & motion primitives:** Absolute spline `move.waypoints` (`[[t, x, y, z, rz?], ...]`), `pose` keyframe arrays (`keys`) & rhythmic `wave` oscillation (`sine`/`cosine`/`triangle`), whole-body `pose_frame` presets, coupled partner frames (`couple_orbit` / `couple` with optional `handLink`), and active `footContact` floor pinning.
- **Stop-Motion Master Tick & Replacement Animation:** Optional `stepFps` (`12` "on twos", `8`, `6`) locks all actors, joints, swaps, lights, and camera cuts to one stepped discrete clock (`THREE.InterpolateDiscrete`) with optional deterministic `jitterMm`/`jitterDeg`, musical `bpm`/`beatsPerBar` timing, live `🎞 Smooth / 12 / 8 / 6 fps` player toggle, and Laika-style `verb: "swap"` (`exclusive` replacement faces/cloth or `cumulative` kit-assembly timelapses).
- **FK-aware 10 ms linter (`reel_check`):** Propagates parent world matrices down `s3d_joint` skeletons, skips intra-character sibling-joint self-collisions, and flags inter-character/static collisions, floor dips, foot float, hand-link drift, and camera sightline occlusions.
- **Animated visual QA (`reel_preview`):** Renders animated timestamps + a 2×2 contact sheet via headless Blender (`sidecar/render-reel.py`) and feeds them to `pilotProvider` for VLM pose/hand-contact/silhouette/framing critique.
- **Two player faces:** Dedicated **`The Reel`** right-sidebar tab + **`↗ Pop out`** standalone cinema player at `/api/reel/player` with **Free Orbit** and **Director Cut** modes.
