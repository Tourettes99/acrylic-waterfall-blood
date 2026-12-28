# Acrylic Waterfall — Blood WASM + WebGL2 + Pure-Blood H.264 CAVLC MP4 Recorder

An interactive full-screen acrylic paint pouring waterfall simulation whose **fluid physics engine AND compressed H.264 `.mp4` screen recorder** are both written from scratch in **Blood (`v0.0.25`)**, compiled to a standalone **~190 KB WebAssembly** module (`wasm32-unknown-unknown`, zero imports, zero external encoder libraries), and rendered through a glossy **WebGL2** clearcoat shader.

## 2-Minute Fluid Demo Video

[![Acrylic Waterfall animated highlight reel](./media/preview.gif)](https://tourettes99.github.io/acrylic-waterfall-blood/demo.html)

- **[▶ Watch full 2-minute video in browser (with chapter jump buttons)](https://tourettes99.github.io/acrylic-waterfall-blood/demo.html)**
- **[🎨 Launch the live interactive simulation in browser](https://tourettes99.github.io/acrylic-waterfall-blood/web/)**
- **[⬇ Download `media/acrylic-waterfall-demo.mp4` (`960×540` · `30 fps` · `7.51 MB`)](https://github.com/Tourettes99/acrylic-waterfall-blood/raw/main/media/acrylic-waterfall-demo.mp4)**

*(GitHub's `/blob/` code viewer shows "files that are this big" for binary MP4s, so use the playable GitHub Pages link above to stream it directly in your browser.)*

- **`0:00`** — **Ocean Abyss** · Stir & Silicone Torch Cells
- **`0:20`** — **Molten Obsidian** · Swirl Vortices & Copper Marble
- **`0:40`** — **Sunset Coral** · Palette Knife Scraping & Ridges
- **`1:00`** — **Iridescent Galaxy** · Concentric Dirty Pour Rings
- **`1:20`** — **Botanical Jade** · Diagonal Knife Ribbons & Swirl
- **`1:40`** — **Nordic Frost** · Custom Metallic Gold Pour Finale

## Architecture

- **`engine/`** — Pure Blood core (`package.blood`, `lib.blood`, `h264_cavlc.blood`, `mp4_recorder.blood`, `paint_tests.blood`)
  - **Fluid engine (`lib.blood`):** 24-plane viscous 2D fluid grid (default **`320×192`**), fused multi-plane semi-Lagrangian advection (`advect_uv` + 9-plane `advect_all_pigments`), Gauss-Seidel SOR pressure projection (`omega = 1.45`), vorticity confinement, domain-warped waterfall emitter with 6 palettes + custom pour color, silicone cell lacing, thickness relief, and metallic mica sheen
  - **H.264 CAVLC encoder (`h264_cavlc.blood`):** ISO/IEC 14496-10 4×4 forward/inverse integer DCT, 4×4/2×2 Hadamard transforms, quantization/dequantization (`MF`/`V` tables), zigzag scan, and full Context-Adaptive Variable-Length Coding (`coeff_token`, `trailing_ones`, `level` suffix adaptation, `total_zeros`, `run_before`)
  - **HQ MP4 recorder & muxer (`mp4_recorder.blood`):** `I_16x16` intra prediction (Vertical / Horizontal / DC / **Plane**) + Chroma 8×8 DC/H/V/**Plane**, in-loop deblocking enabled, `chroma_qp_index_offset = -4`, exact **BT.709** RGB→YCbCr conversion with SPS VUI BT.709 flags + `colr` (`nclx`) box, emulation-prevention EBSP framing, SPS/PPS headers, and full ISO BMFF muxer (`ftyp` / `mdat` / `moov` with `avcC`, `colr`, `stts`, `stss`, `stsc`, `stsz`, `stco`) — verified **warning-free with `ffmpeg`** (`35.81 dB` average PSNR, **~12.5× compression** on real waterfall footage)
  - Built-in unit tests (`blood test`) covering the fluid engine and compressed H.264 MP4 output
- **`web/`** — Full-viewport WebGL2 renderer & 60 fps recorder UI (`index.html`, `style.css`, `shaders.js`, `main.js`, `paint_engine.wasm`)
  - Catmull-Rom bicubic upscaling, analytic normal mapping, triple-light studio clearcoat shader, iridescent mica sparkle, ACES filmic tone mapping, cached WASM typed-array views (zero per-frame GC churn)
  - **Record MP4 (`V`)** button with selectable resolution (`512×288`, `640×368`, `800×448`, **`960×544` qHD**), FPS (`24`, `30`, **`60 fps`**), and H.264 `QP` (`20`, `26`, `32`), live size/frame readout, looping `<video>` preview modal, and **Download `.mp4`**

## Performance (Blood WASM `--opt 3`, Node.js headless benchmark)

| Physics Grid | Cells | Step + Render | Throughput |
| --- | ---: | ---: | ---: |
| `240×144` (Eco) | 34,560 | `7.02 ms/frame` | **142 fps** |
| **`320×192` (Default)** | **61,440** | **`13.01 ms/frame`** | **77 fps** |
| `384×224` (Ultra) | 86,016 | `18.06 ms/frame` | **55 fps** |

*(Fused advection + Gauss-Seidel SOR cut `240×144` frame time from `10.69 ms` → `7.02 ms`, a **1.52× speedup**.)*

## Controls

| Gesture / Key | Action |
| --- | --- |
| Hover glide | Gentle wake ripple across the wet waterfall |
| Left-drag | Active tool (default: **Stir** — pulls ribbons & raises ridges) |
| Right-drag | **Swirl** — rotational marbling vortex |
| Shift-drag | **Palette Knife** — scrapes paint to reveal contrasting under-layer & piles ridge ahead |
| Alt-drag / Middle-drag | **Pour** — concentric dirty-pour acrylic rings (supports custom color picker) |
| Double-click | Local **Torch** — blooms silicone cells open around the cursor |
| Scroll wheel | Resize brush radius |
| **`V`** | Start / Stop **Blood H.264 CAVLC MP4** recording (`60 fps` default) |
| `T` | Global Torch across the entire waterfall |
| `1`–`6` | Switch curated acrylic palettes |
| `Space` | Pause / Resume |
| `R` | Reset fresh cascade |
| `H` | Hide / Show UI |

## Run locally

```powershell
cd web
python -m http.server 8080
```

Open `http://localhost:8080` in your browser.

## Rebuild the Blood WASM engine

```powershell
cd engine
blood check
blood lint
blood test
blood build paint_engine --target wasm32-unknown-unknown --emit cdylib --opt 3 -o ..\web\paint_engine.wasm
```
