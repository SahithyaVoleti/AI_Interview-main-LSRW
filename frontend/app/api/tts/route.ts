import { NextResponse } from "next/server";
import { getApiUrl } from "@/lib/apiBase";

export async function POST(req: Request) {
  try {
    const { text } = await req.json();

    if (!text || text.trim().length === 0) {
      return NextResponse.json(
        { error: "Text is required and cannot be empty" },
        { status: 400 }
      );
    }

    const candidates = [
      getApiUrl("/api/tts"),
      process.env.INTERNAL_BACKEND_URL
        ? `${process.env.INTERNAL_BACKEND_URL.replace(/\/$/, "")}/api/tts`
        : "",
    ]
      .map((v) => (v || "").trim())
      .filter(Boolean);

    let response: Response | null = null;
    let lastError: unknown = null;
    for (const base of candidates) {
      const backendUrl = `${base.replace(/\/$/, "")}?text=${encodeURIComponent(text)}&_=${Date.now()}`;
      try {
        const res = await fetch(backendUrl);
        if (res.ok) {
          response = res;
          break;
        }
        const err = await res.json().catch(() => ({}));
        lastError = new Error(err.error || err.details || `Backend TTS failed: ${res.statusText}`);
      } catch (e) {
        lastError = e;
      }
    }

    if (!response) {
      throw lastError || new Error("Failed to reach any TTS backend");
    }

    const audioBuffer = await response.arrayBuffer();
    const contentType = response.headers.get("content-type") || "audio/wav";

    return new Response(audioBuffer, {
      headers: {
        "Content-Type": contentType,
        "Cache-Control": "no-store, no-cache, must-revalidate",
        Pragma: "no-cache",
      },
    });
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : "Internal server error";
    console.error("TTS Error:", error);
    return NextResponse.json(
      {
        error: "Failed to generate speech",
        details: message,
      },
      { status: 500 }
    );
  }
}
