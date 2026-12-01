const { ipcRenderer } = require('electron');
// Live video on the phone (desktop/phone-pages.mjs): each stream is one WebRTC connection, sending the page or
// simulator window that the app chose. This page never gets anything else: no addresses, files or other windows.
// The connection is set up in one round trip through the relay (no trickled candidates), so start waits for the
// computer's own candidates before it gives its offer.
const streams = new Map();
const gathered = connection => new Promise(resolve => {
  if (connection.iceGatheringState === 'complete') return resolve();
  const done = () => { if (connection.iceGatheringState === 'complete') { connection.removeEventListener('icegatheringstatechange', done); resolve(); } };
  connection.addEventListener('icegatheringstatechange', done);
  setTimeout(resolve, 3500);
});
async function start({ id, iceServers }) {
  const stream = await navigator.mediaDevices.getDisplayMedia({ video: { frameRate: { ideal: 24, max: 30 } }, audio: false });
  const connection = new RTCPeerConnection({ iceServers });
  streams.set(id, { connection, stream });
  const [track] = stream.getVideoTracks();
  track.contentHint = 'detail';
  const sender = connection.addTrack(track, stream);
  connection.addEventListener('connectionstatechange', () => ipcRenderer.send('phone-video:state', { id, state: connection.connectionState }));
  track.addEventListener('ended', () => ipcRenderer.send('phone-video:state', { id, state: 'closed' }));
  // About 2.5 Mbit/s at most, which keeps text sharp at phone size without flooding a mobile connection.
  const parameters = sender.getParameters();
  parameters.encodings = (parameters.encodings && parameters.encodings.length ? parameters.encodings : [{}]).map(encoding => ({ ...encoding, maxBitrate: 2_500_000, maxFramerate: 30 }));
  parameters.degradationPreference = 'maintain-resolution';
  await sender.setParameters(parameters).catch(() => {});
  await connection.setLocalDescription(await connection.createOffer());
  await gathered(connection);
  return connection.localDescription.sdp;
}
async function answer({ id, answer: sdp }) {
  const entry = streams.get(id);
  if (!entry) throw Error('That video ended. Start it again.');
  await entry.connection.setRemoteDescription({ type: 'answer', sdp });
  return { state: entry.connection.connectionState };
}
function stop({ id }) {
  const entry = streams.get(id);
  if (!entry) return { stopped: true };
  streams.delete(id);
  for (const track of entry.stream.getTracks()) track.stop();
  entry.connection.close();
  return { stopped: true };
}
const commands = { start, answer, stop };
ipcRenderer.on('phone-video:command', async (_event, command) => {
  try { ipcRenderer.send('phone-video:reply', { request: command.request, ok: true, value: await commands[command.type](command) }); }
  catch (error) { ipcRenderer.send('phone-video:reply', { request: command.request, ok: false, error: error?.message || String(error) }); }
});
