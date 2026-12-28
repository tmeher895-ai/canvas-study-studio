# Canvas Study Studio (Website + Chrome Side Panel Companion)

A privacy-first web app (PWA) **and** Manifest V3 Chrome Side Panel extension designed to sit right beside **Canvas LMS** (including GFTN modules) — capturing **both video slides AND spoken voice transcripts** with zero downloads or screen recordings.

## Run Locally on Windows
Double-click **`start-website.bat`** — it launches a local server and opens `http://localhost:8080` in Chrome (no Node.js or Python required).

## Chrome Side Panel Extension (Manifest V3)
Want it docked natively inside Chrome right next to Canvas?
1. Open **`chrome://extensions`** → turn ON **Developer mode**.
2. Click **Load unpacked** → select the sibling **`canvas-study-extension`** folder.
3. Click the extension icon to open the Side Panel with **`Auto-Scan Active Canvas Tab`** and **`Pull Canvas Captions`**.

## Key Features
- **Fixed Dual Video + Audio Scanner (`Scan`):** Silent `GainNode` (zero speaker echo), compressed `MediaRecorder` audio chunks every 8–30s (default 12s), live volume meter, chunk countdown, instant **Transcribe Now**, persistent audio warning with **Mic Audio** + **Free Chrome Live Speech-to-Text** (no API key needed!), **Video/Audio File Upload**, **Canvas CC / `.vtt` / `.srt` Importer**, and **Ctrl+V** screenshot paste for DRM videos.
- **Strict Verbatim Notes (`Notes`):** Slide-by-slide verbatim view with `[Unclear - Verify Slide #X]` warning tags, synced voice transcripts, **Voice Transcript Only** toggle, thumbnail toggle, search, **Important Points** extraction, and export to **PDF**, **Markdown (`.md`)**, and **Text (`.txt`)**.
- **PYQ Analyzer & Predictor (`PYQ`):** Upload **PDF, DOCX (built-in browser reader), images, `.txt`, `.md`, `.csv`**, or pasted text. **Slide ↔ PYQ Cross-Reference Matrix** (`🔥 High Probability`, `⚡ Medium Priority`, `📘 Low Priority`) + **Exam Prediction Dashboard**.
- **Interactive Quiz (`Quiz`):** MCQ, True/False, and Fill-in-the-Blank with instant grading, exact **`Source: Slide #X`** citations, timer mode, keyboard shortcuts (`1–4`, `←/→`), and **Weak-Topic Tracker**.
- **Subjective Practice (`Practice`):** **2 / 5 / 10 Mark** questions with **Evaluate My Answer** (strict slide keyword highlighting) and **Mastered / Needs Review** toggle.

## API Keys & Zero-Key Local Mode
- Click **⚙ Settings** to choose **Google Gemini** (free key at https://aistudio.google.com/apikey), **OpenAI** (`gpt-4o-mini` / `gpt-4o` + `whisper-1`), or **Local Mode**.
- Works immediately with **no API key** via the pre-loaded **GFTN Sample Module**, **Free Live STT**, and built-in local extractors/graders.

## Deploy Live for Free
Drag the `study-studio-site` folder onto **https://app.netlify.com/drop** (or upload to Cloudflare Pages / GitHub Pages / Vercel) to get a live `https://` URL in seconds.
