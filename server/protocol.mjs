// server/protocol.mjs —— 紧凑二进制帧编码器 (Magic 0x48, 兼容 Classic/Payload/Crown 扩展行)

export const EV_INDEX = new Map([
  ['kill', 0], ['wiped', 1], ['item', 2], ['ult', 3], ['trap', 4], ['slice', 5],
  ['heal', 6], ['phantom', 7], ['deflect', 8], ['score', 9], ['skill', 10],
  ['move_s', 11], ['def_s', 12], ['shot', 13], ['windup', 14], ['crit', 15],
  ['damage', 16], ['control', 17],
  ['crown_pick', 18], ['crown_drop', 19],
  ['mfire', 20], ['mwarn', 21], ['mburst', 22], ['mhit', 23], ['mdown', 24], ['mbuild', 25],
]);

export function encodeBinaryFrame(fr) {
  const segs = fr.stateLine.split('|');
  const hdr = segs[0].trim().split(/\s+/);
  const t = parseInt(hdr[1], 10) || 0;
  const scoreA = parseInt(hdr[2], 10) || 0;
  const scoreB = parseInt(hdr[3], 10) || 0;
  const rawZoneOwner = parseInt(hdr[4], 10);
  const zoneOwner = Number.isNaN(rawZoneOwner) ? -1 : rawZoneOwner;
  const zoneProg = parseInt(hdr[5], 10) || 0;
  const hpOn = parseInt(hdr[6], 10) || 0;
  const hpTmr = parseInt(hdr[7], 10) || 0;
  const spOn = parseInt(hdr[8], 10) || 0;
  const spTmr = parseInt(hdr[9], 10) || 0;

  const projs = (fr.projLines || []).slice(0, 255);
  const evs = (fr.newEvents || []).slice(0, 255);
  const extLines = Array.isArray(fr.extLines) ? fr.extLines : [];
  const extText = extLines.length > 0 ? extLines.join('\n') : '';
  const extBytes = extText ? Buffer.from(extText, 'utf8') : null;
  const hasExt = extBytes && extBytes.length > 0;

  const baseBytes = 22 + 6 * 56 + projs.length * 26 + evs.length * 20;
  const totalBytes = baseBytes + (hasExt ? 4 + extBytes.length : 0);
  const buf = Buffer.allocUnsafe(totalBytes);
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);

  dv.setUint8(0, 0x48);
  dv.setUint8(1, (fr.over ? 1 : 0) | (hasExt ? 2 : 0));
  dv.setUint32(2, t >>> 0, true);
  dv.setInt16(6, scoreA, true);
  dv.setInt16(8, scoreB, true);
  dv.setInt8(10, zoneOwner);
  dv.setUint16(11, zoneProg, true);
  dv.setUint8(13, hpOn);
  dv.setUint16(14, hpTmr, true);
  dv.setUint8(16, spOn);
  dv.setUint16(17, spTmr, true);
  dv.setUint8(19, projs.length);
  dv.setUint8(20, evs.length);
  dv.setUint8(21, 0);

  let off = 22;
  for (let p = 0; p < 6; p++) {
    const f = (segs[p + 1] || '').trim().split(/\s+/).map((v) => parseInt(v, 10) || 0);
    dv.setInt32(off, f[0] || 0, true); off += 4;
    dv.setInt32(off, f[1] || 0, true); off += 4;
    dv.setInt32(off, f[2] || 0, true); off += 4;
    dv.setUint16(off, Math.max(0, Math.min(65535, f[3] || 0)), true); off += 2;
    dv.setUint16(off, Math.max(0, Math.min(65535, f[4] || 0)), true); off += 2;
    dv.setUint16(off, Math.max(0, Math.min(65535, f[5] || 0)), true); off += 2;
    dv.setUint16(off, Math.max(0, Math.min(65535, f[6] || 0)), true); off += 2;
    dv.setUint32(off, (f[9] || 0) >>> 0, true); off += 4;
    dv.setInt32(off, f[11] || 0, true); off += 4;
    dv.setInt32(off, f[13] || 0, true); off += 4;
    dv.setInt32(off, f[22] || 0, true); off += 4;
    dv.setUint8(off++, f[7] ? 1 : 0);
    dv.setUint8(off++, Math.min(255, Math.max(0, f[8] || 0)));
    dv.setUint8(off++, Math.min(255, Math.max(0, f[10] || 0)));
    dv.setUint8(off++, Math.min(255, Math.max(0, f[12] || 0)));
    dv.setUint8(off++, Math.min(255, Math.max(0, f[14] || 0)));
    dv.setUint8(off++, Math.min(255, Math.max(0, f[15] || 0)));
    dv.setUint8(off++, Math.min(255, Math.max(0, f[16] || 0)));
    dv.setUint8(off++, Math.min(255, Math.max(0, f[23] || 0)));
    dv.setUint8(off++, Math.min(255, Math.max(0, f[24] || 0)));
    dv.setUint8(off++, Math.min(255, Math.max(0, f[25] || 0)));
    dv.setUint16(off, Math.min(65535, Math.max(0, f[17] || 0)), true); off += 2;
    dv.setUint16(off, Math.min(65535, Math.max(0, f[18] || 0)), true); off += 2;
    dv.setUint16(off, Math.min(65535, Math.max(0, f[19] || 0)), true); off += 2;
    dv.setUint16(off, Math.min(65535, Math.max(0, f[20] || 0)), true); off += 2;
    dv.setUint16(off, Math.min(65535, Math.max(0, f[21] || 0)), true); off += 2;
  }

  for (const pl of projs) {
    const f = pl.trim().split(/\s+/);
    dv.setUint16(off, parseInt(f[2], 10) || 0, true); off += 2;
    dv.setUint8(off++, parseInt(f[3], 10) || 0);
    dv.setUint8(off++, parseInt(f[4], 10) || 0);
    dv.setUint8(off++, parseInt(f[5], 10) || 0);
    dv.setUint8(off++, 0);
    dv.setInt32(off, parseInt(f[6], 10) || 0, true); off += 4;
    dv.setInt32(off, parseInt(f[7], 10) || 0, true); off += 4;
    dv.setInt32(off, parseInt(f[8], 10) || 0, true); off += 4;
    dv.setInt32(off, parseInt(f[9], 10) || 0, true); off += 4;
    dv.setInt32(off, parseInt(f[10], 10) || 0, true); off += 4;
  }

  for (const ev of evs) {
    const f = ev.trim().split(/\s+/);
    dv.setUint8(off++, EV_INDEX.get(f[2]) ?? 10);
    dv.setUint8(off++, 0); dv.setUint8(off++, 0); dv.setUint8(off++, 0);
    dv.setInt32(off, parseInt(f[3], 10) || 0, true); off += 4;
    dv.setInt32(off, parseInt(f[4], 10) || 0, true); off += 4;
    dv.setInt32(off, parseInt(f[5], 10) || 0, true); off += 4;
    dv.setInt32(off, parseInt(f[6], 10) || 0, true); off += 4;
  }

  if (hasExt) {
    dv.setUint32(off, extBytes.length >>> 0, true); off += 4;
    extBytes.copy(buf, off);
  }
  return buf;
}
