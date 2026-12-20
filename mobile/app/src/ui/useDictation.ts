import { ExpoSpeechRecognitionModule, useSpeechRecognitionEvent } from "expo-speech-recognition";
import { useCallback, useEffect, useRef, useState } from "react";

/**
 * Talk instead of typing. One recogniser for the app: the composer uses it
 * for dictation, and a voice allow uses it to hear "confirm". `onText` gets
 * the words so far, and once more with `final` true when the person stops.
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
  const mine = useRef(false);
  const last = useRef("");
  const cb = useRef(onText);
  cb.current = onText;

  useSpeechRecognitionEvent("result", (e) => {
    if (!mine.current) return;
    const text = e.results[0]?.transcript ?? "";
    last.current = text;
    cb.current(text, e.isFinal);
  });
  useSpeechRecognitionEvent("end", () => {
    if (!mine.current) return;
    mine.current = false;
    setListening(false);
  });
  useSpeechRecognitionEvent("error", (e) => {
    if (!mine.current) return;
    mine.current = false;
    setListening(false);
    // Stopping before any words came is not a failure worth a line.
    if (e.error !== "aborted" && e.error !== "no-speech") setError(e.message || "Dictation stopped.");
  });

  useEffect(() => {
    return () => {
      if (!mine.current) return;
      mine.current = false;
      ExpoSpeechRecognitionModule.abort();
    };
  }, []);

  const start = useCallback(async () => {
    setError(null);
    const perm = await ExpoSpeechRecognitionModule.requestPermissionsAsync();
    if (!perm.granted) {
      setError("Feynest needs the microphone and speech recognition, in Settings.");
      return false;
    }
    last.current = "";
    mine.current = true;
    setListening(true);
    ExpoSpeechRecognitionModule.start({ lang: "en-US", interimResults: true, continuous: false, addsPunctuation: true });
    return true;
  }, []);

  const stop = useCallback(() => {
    if (!mine.current) return;
    ExpoSpeechRecognitionModule.stop();
  }, []);

  const cancel = useCallback(() => {
    if (!mine.current) return;
    mine.current = false;
    last.current = "";
    setListening(false);
    ExpoSpeechRecognitionModule.abort();
  }, []);

  return { listening, start, stop, cancel, error };
}
