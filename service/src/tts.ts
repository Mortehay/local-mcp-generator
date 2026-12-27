export class TtsUnavailable extends Error {}

/** The words and the recording a voice is copied from. */
export interface VoiceSample { wav: Buffer; text: string }

/** The Qwen3-TTS server in docker/tts. */
export class Tts {
  constructor(readonly url: string) {}

  /** Which of its two models is on the card; undefined when the server can't be reached. */
  async health(): Promise<{ loaded: "design" | "speak" | null } | undefined> {
    try {
      const res = await fetch(`${this.url}/health`, { signal: AbortSignal.timeout(3000) });
      return res.ok ? (await res.json()) as { loaded: "design" | "speak" | null } : undefined;
    } catch {
      return undefined;
    }
  }

  /** Speaks in a new voice made from a description. */
  design(text: string, voice: string, seed: number, signal: AbortSignal): Promise<Buffer> {
    return this.speech("design", { text, voice, seed }, signal);
  }

  /** Speaks in the voice of a sample. */
  speak(text: string, sample: VoiceSample, seed: number, signal: AbortSignal): Promise<Buffer> {
    return this.speech("speak", { text, sample: sample.wav.toString("base64"), sampleText: sample.text, seed }, signal);
  }

  /** Gives the card back; a server that is off holds nothing. */
  async unload(): Promise<void> {
    await fetch(`${this.url}/unload`, { method: "POST", signal: AbortSignal.timeout(120_000) }).catch(() => undefined);
  }

  private async speech(path: string, body: Record<string, unknown>, signal: AbortSignal): Promise<Buffer> {
    // The model now and then misses the end of the text; another seed gets it right.
    for (let attempt = 0; ; attempt++) {
      let res: Response;
      try {
        res = await fetch(`${this.url}/${path}`, {
          method: "POST", headers: { "Content-Type": "application/json" }, signal,
          body: JSON.stringify({ ...body, seed: (body.seed as number) + attempt * 1000 }),
        });
      } catch (e) {
        if (signal.aborted) throw e;
        throw new TtsUnavailable(`The speech server is not answering at ${this.url}. Start it with make tts-up on the asset computer.`);
      }
      if (res.ok) return Buffer.from(await res.arrayBuffer());
      const error = await res.json().then((b) => (b as { error?: string }).error, () => undefined);
      if (res.status === 422 && attempt < 2) continue;
      throw new TtsUnavailable(`The speech server answered ${res.status}: ${error ?? "no reason given"}`);
    }
  }
}
