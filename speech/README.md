# speech

Audio in, transcript events out. One WebSocket per session; see `src/speech/events.py`
for every message. Runs on the Monash box in the `diarize` conda env (GPU).

```bash
# on the box
conda activate diarize
cd ~/yt-stream/speech && pip install -e ".[dev]"
python -m speech.server                      # 127.0.0.1:8100, data under ./data
curl -s 127.0.0.1:8100/healthz
pytest -q                                    # no GPU needed

# on your machine: tunnel it, then the backend's SPEECH_URL=ws://127.0.0.1:8100/sessions works
../vps/monash.sh -N -L 8100:127.0.0.1:8100
```

Env: `SPEECH_HOST`, `SPEECH_PORT`, `SPEECH_DATA`, `SPEECH_MODEL` (default `large-v3`;
`small` is handy for a quick check). Every session leaves `data/<session_id>/audio.raw`
(16 kHz mono s16le) and `events.jsonl`. Replay one later with `{"file": ".../audio.raw"}`
once phase 5 teaches `FileSource` about raw input; until then point it at any file ffmpeg reads.
