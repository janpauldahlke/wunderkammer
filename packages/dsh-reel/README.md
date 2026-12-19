# dsh-reel

Live diorama choreography & cinematography layer for Wunderkammer Studio.

- **Zero-bloat playback:** Geometry stays immutable in `asset.glb`. Motion lives in tiny named reel JSON files (`reels/<name>.json`, e.g. `idle`, `trailer`) stored alongside each scene.
- **4 LLM-friendly tools (Qwen 27B/8B floor):** `reel_cast`, `reel_direct`, `reel_camera`, `reel_check`.
- **Two player faces:** Dedicated **`The Reel`** right-sidebar tab + **`↗ Pop out`** standalone cinema player at `/api/reel/player` with **Free Orbit** and **Director Cut** modes.
