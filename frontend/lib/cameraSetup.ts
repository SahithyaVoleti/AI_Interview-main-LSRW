/** Shared webcam helpers for interview identity verification and proctoring. */

export type VideoDevice = { deviceId: string; label: string };

export async function listVideoDevices(): Promise<VideoDevice[]> {
  if (typeof navigator === 'undefined' || !navigator.mediaDevices?.enumerateDevices) return [];
  try {
    const devices = await navigator.mediaDevices.enumerateDevices();
    return devices
      .filter((d) => d.kind === 'videoinput' && d.deviceId)
      .map((d, i) => ({
        deviceId: d.deviceId,
        label: d.label?.trim() || `Camera ${i + 1}`,
      }));
  } catch {
    return [];
  }
}

export function buildVideoConstraints(preferredDeviceId?: string): MediaTrackConstraints {
  const base: MediaTrackConstraints = {
    width: { ideal: 1280, min: 640 },
    height: { ideal: 720, min: 480 },
    frameRate: { ideal: 24, max: 30 },
    facingMode: preferredDeviceId ? undefined : 'user',
  };
  if (preferredDeviceId) {
    return { ...base, deviceId: { ideal: preferredDeviceId } };
  }
  return base;
}

/** Apply exposure / brightness / focus when the browser supports advanced camera controls. */
export async function tuneVideoTrack(stream: MediaStream): Promise<void> {
  const track = stream.getVideoTracks()[0];
  if (!track?.applyConstraints) return;

  const caps = track.getCapabilities?.() as Record<string, unknown> | undefined;
  if (!caps) return;

  const advanced: Record<string, unknown> = {};

  const exposureModes = caps.exposureMode as string[] | undefined;
  if (exposureModes?.includes('continuous')) advanced.exposureMode = 'continuous';

  const wbModes = caps.whiteBalanceMode as string[] | undefined;
  if (wbModes?.includes('continuous')) advanced.whiteBalanceMode = 'continuous';

  const focusModes = caps.focusMode as string[] | undefined;
  if (focusModes?.includes('continuous')) advanced.focusMode = 'continuous';

  const brightness = caps.brightness as { min?: number; max?: number } | undefined;
  if (brightness && typeof brightness.max === 'number') {
    const min = brightness.min ?? 0;
    const span = brightness.max - min;
    advanced.brightness = min + span * 0.55;
  }

  const expComp = caps.exposureCompensation as { min?: number; max?: number } | undefined;
  if (expComp && typeof expComp.max === 'number') {
    const min = expComp.min ?? 0;
    const span = expComp.max - min;
    advanced.exposureCompensation = min + span * 0.35;
  }

  if (!Object.keys(advanced).length) return;

  try {
    await track.applyConstraints({ advanced: [advanced] } as MediaTrackConstraints);
  } catch {
    try {
      await track.applyConstraints({ advanced: [advanced] } as MediaTrackConstraints);
    } catch {
      /* browser may not support advanced constraints */
    }
  }
}

/** Sample average luminance 0–255 from a playing video element. */
export function measureVideoBrightness(video: HTMLVideoElement): number | null {
  if (!video.videoWidth || !video.videoHeight || video.readyState < 2) return null;
  try {
    const canvas = document.createElement('canvas');
    const w = 64;
    const h = Math.round((video.videoHeight / video.videoWidth) * w);
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return null;
    ctx.drawImage(video, 0, 0, w, h);
    const { data } = ctx.getImageData(0, 0, w, h);
    let sum = 0;
    for (let i = 0; i < data.length; i += 4) {
      sum += 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
    }
    return sum / (data.length / 4);
  } catch {
    return null;
  }
}

export const CAMERA_DEVICE_STORAGE_KEY = 'interviewai_preferred_camera_id';
