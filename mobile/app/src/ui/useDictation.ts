import { useCallback, useEffect, useRef, useState } from "react";
import { acquireRecognizer, speechPermission, type RecognizerLease } from "../voice/recognizer";

/**
 * Talk instead of typing. One recogniser for the app: the composer uses it
 * for dictation, a voice allow uses it to hear "confirm", and Glasses mode
 * listens through it too (voice/recognizer.ts hands it to one owner at a
 * time). `onText` gets the words so far, and once more with `final` true when
 * the person stops.
 */
export function useDictation(onText: (text: string, final: boolean) => void): {
  listening: boolean;
  start: () => Promise<boolean>;
  stop: () => void;
  cancel: () => void;
  error: string | null;
} {
  const [listening, setListening] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const lease = useRef<RecognizerLease | null>(null);
  const cb = useRef(onText);
  cb.current = onText;

  useEffect(() => {
    return () => {
      lease.current?.abort();
      lease.current = null;
    };
  }, []);

  const start = useCallback(async () => {
    setError(null);
    if (!(await speechPermission())) {
      setError("Feynest needs the microphone and speech recognition, in Settings.");
      return false;
    }
    setListening(true);
    const ended = (id: number) => {
      if (lease.current && lease.current.id !== id) return;
      lease.current = null;
      setListening(false);
    };
    let id = -1;
    const got = await acquireRecognizer(
      {
        onResult: (text, final) => cb.current(text, final),
        onEnd: () => ended(id),
        onLost: () => ended(id),
        onError: (code, message) => {
          ended(id);
          // Stopping before any words came is not a failure worth a line.
          if (code !== "aborted" && code !== "no-speech") setError(message || "Dictation stopped.");
        },
      },
      { lang: "en-US", interimResults: true, continuous: false, addsPunctuation: true },
    );
    if (!got) {
      setListening(false);
      return false;
    }
    id = got.id;
    lease.current = got;
    return true;
  }, []);

  const stop = useCallback(() => {
    lease.current?.stop();
  }, []);

  const cancel = useCallback(() => {
    const l = lease.current;
    if (!l) return;
    lease.current = null;
    setListening(false);
    l.abort();
  }, []);

  return { listening, start, stop, cancel, error };
}
