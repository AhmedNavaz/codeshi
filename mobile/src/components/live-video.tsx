'use dom';
// Live video of a page or a simulator, straight from the computer over WebRTC (desktop/phone-pages.mjs). The computer's
// offer arrives through the relay; this answers it, and the video then flows directly between the two, encrypted by
// WebRTC. It only receives: no camera or microphone is asked for, and taps are handled by the app above it.
import { useEffect, useRef } from 'react';

export default function LiveVideo({ offer, iceServers, onAnswer, onState }: {
  offer: string; iceServers: { urls: string[] }[];
  onAnswer: (sdp: string) => Promise<void>;
  onState: (state: string) => Promise<void>;
  dom?: import('expo/dom').DOMProps;
}) {
  const video = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    if (typeof RTCPeerConnection === 'undefined') { onState('unsupported').catch(() => {}); return; }
    let closed = false;
    const connection = new RTCPeerConnection({ iceServers });
    connection.ontrack = event => {
      const element = video.current;
      if (!element) return;
      element.srcObject = event.streams[0] || new MediaStream([event.track]);
      element.play().catch(() => {});
    };
    connection.onconnectionstatechange = () => { if (!closed) onState(connection.connectionState).catch(() => {}); };
    (async () => {
      try {
        await connection.setRemoteDescription({ type: 'offer', sdp: offer });
        await connection.setLocalDescription(await connection.createAnswer());
        // One round trip through the relay: wait for this phone's own candidates before answering.
        await new Promise<void>(resolve => {
          if (connection.iceGatheringState === 'complete') { resolve(); return; }
          connection.addEventListener('icegatheringstatechange', () => { if (connection.iceGatheringState === 'complete') resolve(); });
          setTimeout(resolve, 3000);
        });
        if (!closed && connection.localDescription) await onAnswer(connection.localDescription.sdp);
      } catch { if (!closed) onState('failed').catch(() => {}); }
    })();
    return () => { closed = true; connection.close(); };
    // A new offer is a new connection; the callbacks change on every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [offer]);
  return <video ref={video} autoPlay playsInline muted style={{ width: '100vw', height: '100vh', objectFit: 'contain', background: 'transparent', display: 'block', pointerEvents: 'none' }} />;
}
