import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { deflateRawSync } from 'node:zlib';
import {
  ACMI_KEYFRAME_INTERVAL,
  AcmiRecordingParser,
  findAcmiFrameIndex,
  generateSampleAcmiText,
  materializeAcmiFrame,
  parseAcmiText,
} from '../src/utils/acmiParser.ts';
import { crc32, parseAcmiFileStreaming } from '../src/utils/acmiImport.ts';

function buildZip(entries: { name: string; data: Uint8Array; crcOverride?: number }[]): Uint8Array {
  const chunks: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const entry of entries) {
    const compressed = deflateRawSync(entry.data);
    const name = Buffer.from(entry.name, 'utf8');
    const crc = entry.crcOverride ?? crc32(entry.data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(8, 8);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(compressed.length, 18);
    local.writeUInt32LE(entry.data.length, 22);
    local.writeUInt16LE(name.length, 26);
    chunks.push(local, name, compressed);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(8, 10);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(compressed.length, 20);
    central.writeUInt32LE(entry.data.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, name);
    offset += local.length + name.length + compressed.length;
  }
  const cd = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cd.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return new Uint8Array(Buffer.concat([...chunks, cd, eocd]));
}

describe('ACMI streaming parser', () => {
  test('chunked feeding matches whole-text parsing, incl. escapes and continuations', () => {
    const text = [
      'FileType=text/acmi/tacview',
      '0,ReferenceLatitude=42',
      '0,ReferenceLongitude=41',
      '0,Title=Chunked\\, Test\\',
      'continued',
      '#0',
      '101,T=0|0|7620,Name=F-16CM,Type=Air+FixedWing,Color=Blue,CallSign=Viper\\, 1,Pilot=Maj. Vance',
      '102,T=0.5|0.5|7620,Name=Su-27,Type=Air+FixedWing,Color=Red,CallSign=Bear 41',
      '#1',
      '101,T=0.01|0|7620',
      '#2',
      '101,T=0.02|0|7620',
      '#3',
      '-102',
      '101,T=0.03|0|7620',
    ].join('\r\n');
    const whole = parseAcmiText(text, 'chunked');
    for (const chunkSize of [1, 3, 7, 64, 4096]) {
      const parser = new AcmiRecordingParser('chunked');
      for (let i = 0; i < text.length; i += chunkSize) parser.feed(text.slice(i, i + chunkSize));
      const mission = parser.finish();
      assert.equal(mission.title, whole.title);
      assert.equal(mission.frames.length, whole.frames.length, `chunk ${chunkSize}`);
      const a = [...materializeAcmiFrame(mission, mission.frames.length - 1).values()];
      const b = [...materializeAcmiFrame(whole, whole.frames.length - 1).values()];
      assert.deepEqual(a, b, `chunk ${chunkSize}`);
    }
    const last = materializeAcmiFrame(whole, whole.frames.length - 1);
    assert.equal(last.get('101')?.callsign, 'Viper, 1');
    assert.equal(last.has('102'), false);
  });

  test('sample sortie fed in small chunks gives identical frames', () => {
    const text = generateSampleAcmiText();
    const parser = new AcmiRecordingParser('sample');
    for (let i = 0; i < text.length; i += 997) parser.feed(text.slice(i, i + 997));
    const mission = parser.finish();
    assert.equal(mission.frames.length, 61);
    assert.equal(materializeAcmiFrame(mission, 60).size, 6);
  });

  test('oversized single line is rejected', () => {
    const parser = new AcmiRecordingParser('huge');
    assert.throws(() => parser.feed(`101,T=${'0'.repeat(1_000_001)}`), /oversized line/);
  });

  test('excluded churn creates no frames; a type change can revive an entity', () => {
    const lines = ['0,ReferenceLatitude=42', '0,ReferenceLongitude=41', '#0'];
    lines.push('101,T=0|0|7620,Name=F-16CM,Type=Air+FixedWing,Color=Blue,CallSign=A');
    for (let t = 1; t <= 5; t++) {
      lines.push(`#${t}`);
      lines.push(`201,T=0.1|0.1|7000,Name=Chaff,Type=Misc+Decoy+Chaff,Color=Blue`);
      lines.push(`202,T=0.2|0.2|7000,Name=AIM-120,Type=Weapon+Missile,Color=Blue`);
      lines.push('-201');
    }
    lines.push('#6');
    lines.push('202,T=0.3|0.3|7620,Name=F-16CM,Type=Air+FixedWing,Color=Blue,CallSign=Revived');
    lines.push('#7');
    lines.push('202,T=0.31|0.3|7620');
    const mission = parseAcmiText(lines.join('\n'), 'churn');
    // Only frames where included tracks change: initial, revive, move.
    for (const frame of mission.frames) {
      assert.equal(frame.changes.has('201'), false);
    }
    const last = materializeAcmiFrame(mission, mission.frames.length - 1);
    assert.equal(last.get('202')?.callsign, 'Revived');
    assert.equal(last.has('201'), false);
  });
});

describe('ACMI delta frames and materialisation', () => {
  function longRecording(): string {
    const lines = ['0,ReferenceLatitude=42', '0,ReferenceLongitude=41'];
    for (let t = 0; t <= 300; t++) {
      lines.push(`#${t}`);
      lines.push(
        `101,T=${(t * 0.001).toFixed(4)}|0|7620,Name=F-16CM,Type=Air+FixedWing,Color=Blue,CallSign=Mover`
      );
      if (t === 0) {
        lines.push('102,T=0.5|0.5|100,Name=1L13 EWR,Type=Ground+AntiAircraft,Color=Red,CallSign=Site');
        lines.push('103,T=0.9|0.9|7620,Name=Su-27,Type=Air+FixedWing,Color=Red,CallSign=Doomed');
      }
      if (t === 150) lines.push('-103');
      if (t === 200) {
        lines.push('103,T=0.8|0.8|7620,Name=Su-27,Type=Air+FixedWing,Color=Red,CallSign=Back');
      }
    }
    return lines.join('\n');
  }

  test('keyframes every interval, deltas stay small, materialisation is exact', () => {
    const mission = parseAcmiText(longRecording(), 'long');
    assert.ok(mission.frames.length > 2 * ACMI_KEYFRAME_INTERVAL);
    mission.frames.forEach((frame, i) => {
      if (i % ACMI_KEYFRAME_INTERVAL === 0) assert.ok(frame.snapshot, `frame ${i} keyframe`);
      else assert.equal(frame.snapshot, undefined, `frame ${i} not keyframe`);
      // One mover (+ occasional events): deltas must not grow with track count.
      assert.ok(frame.changes.size <= 3, `frame ${i} changes ${frame.changes.size}`);
    });

    const at = (t: number) => materializeAcmiFrame(mission, findAcmiFrameIndex(mission, t));
    assert.equal(at(0).size, 3);
    assert.equal(at(149).has('103'), true);
    assert.equal(at(151).has('103'), false);
    assert.equal(at(250).get('103')?.callsign, 'Back');
    const mover = at(250).get('101');
    assert.ok(mover);
    assert.ok(Math.abs(mover.lon - (41 + 0.25)) < 0.002, `lon ${mover.lon}`);
    // Trail history: capped at 60 points (matching the trail-length
    // slider's maximum), oldest first, ending at the frame.
    assert.equal(mover.history.length, 60);
    for (let i = 1; i < mover.history.length; i++) {
      assert.ok(mover.history[i].t > mover.history[i - 1].t);
    }
    assert.ok(Math.abs(mover.history[59].lon - mover.lon) < 0.002);
    // Recreated track history must not cross its removal.
    const back = at(210).get('103');
    assert.ok(back);
    assert.ok(back.history.every((p) => p.t >= 200), JSON.stringify(back.history));
  });

  test('track metadata is shared until a static field changes', () => {
    const text = [
      '0,ReferenceLatitude=42',
      '0,ReferenceLongitude=41',
      '#0',
      '101,T=0|0|7620,Name=F-16CM,Type=Air+FixedWing,Color=Blue,CallSign=A,Pilot=P1',
      '#1',
      '101,T=0.01|0|7620',
      '#2',
      '101,T=0.02|0|7620,CallSign=B',
      '#3',
      '101,T=0.03|0|7620',
    ].join('\n');
    const mission = parseAcmiText(text, 'meta');
    const metas = mission.frames
      .map((f) => f.changes.get('101')?.meta)
      .filter((m) => m !== undefined);
    assert.ok(metas.length >= 3);
    assert.equal(metas[0], metas[1]); // shared
    assert.notEqual(metas[1], metas[2]); // callsign changed
    assert.equal(metas[2]?.callsign, 'B');
    assert.equal(metas[2], metas[3]); // shared again
  });

  test('findAcmiFrameIndex clamps and binary-searches', () => {
    const mission = parseAcmiText(longRecording(), 'long');
    assert.equal(findAcmiFrameIndex(mission, -5), 0);
    assert.equal(findAcmiFrameIndex(mission, 0), 0);
    const idx = findAcmiFrameIndex(mission, 123.4);
    assert.ok(mission.frames[idx].timeSec <= 123.4);
    assert.ok(mission.frames[idx + 1].timeSec > 123.4);
    assert.equal(findAcmiFrameIndex(mission, 99999), mission.frames.length - 1);
  });
});

describe('ACMI streaming file import', () => {
  test('parses zipped and plain recordings from a File stream', async () => {
    const acmi = new TextEncoder().encode(generateSampleAcmiText());
    const zipped = buildZip([
      { name: 'readme.txt', data: new TextEncoder().encode('hello') },
      { name: 'sortie.zip.acmi', data: acmi },
    ]);
    const fractions: number[] = [];
    const mission = await parseAcmiFileStreaming(new File([zipped as BlobPart], 'sortie.zip.acmi'), {
      onProgress: (p) => {
        if (p.fraction !== null) fractions.push(p.fraction);
      },
    });
    assert.equal(mission.frames.length, 61);
    assert.equal(materializeAcmiFrame(mission, 60).size, 6);
    assert.equal(fractions[fractions.length - 1], 1);
    for (let i = 1; i < fractions.length; i++) assert.ok(fractions[i] >= fractions[i - 1]);

    const plain = await parseAcmiFileStreaming(
      new File([generateSampleAcmiText()], 'sample.txt.acmi')
    );
    assert.equal(plain.frames.length, 61);
  });

  test('rejects CRC mismatch and honours abort', async () => {
    const acmi = new TextEncoder().encode(generateSampleAcmiText());
    const corrupt = buildZip([{ name: 'sortie.acmi', data: acmi, crcOverride: 12345 }]);
    await assert.rejects(
      parseAcmiFileStreaming(new File([corrupt as BlobPart], 'sortie.acmi')),
      /CRC/
    );

    const controller = new AbortController();
    controller.abort();
    await assert.rejects(
      parseAcmiFileStreaming(new File([generateSampleAcmiText()], 'sample.txt.acmi'), {
        signal: controller.signal,
      }),
      (err: unknown) => err instanceof Error && err.name === 'AbortError'
    );
  });
});
