export type CaptureUrlError = "" | "missing-url" | "invalid-url" | "multiple-urls" | "input-too-long";
export function parseCaptureUrlInput(value: unknown): { url: string; candidates: string[]; error: CaptureUrlError };
