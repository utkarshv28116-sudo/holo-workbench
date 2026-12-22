"""
voice_to_text.py — Transcribes a recorded 16kHz mono PCM WAV file into text.
Uses Python SpeechRecognition (no PyAudio needed).
"""

import argparse
import json
import sys
import speech_recognition as sr


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--wav", required=True)
    args = parser.parse_args()

    rec = sr.Recognizer()
    try:
        with sr.AudioFile(args.wav) as source:
            audio = rec.record(source)
        text = rec.recognize_google(audio)
        print(json.dumps({"ok": True, "text": text.strip()}))
    except sr.UnknownValueError:
        print(json.dumps({"ok": False, "error": "Could not hear clear speech — try speaking a bit closer to the mic."}))
    except sr.RequestError as e:
        print(json.dumps({"ok": False, "error": f"Speech recognition unavailable: {e}"}))
    except Exception as e:
        print(json.dumps({"ok": False, "error": str(e)}))
        sys.exit(1)


if __name__ == "__main__":
    main()
