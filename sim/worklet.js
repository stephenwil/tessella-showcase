// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Leo Kuroshita (@kurogedelic), Hügelton Instruments
// melodee-tess in an AudioWorklet: Felucca's web/emu/worklet.js (hugelton/Felucca), unchanged but for the names and
// the demo. melodee.wasm is the whole FM-1 firmware against a simulated FM-1 (web/sim/sim.c, which exports
// Felucca's web_* interface; it has no flash, so the flash code below stays idle). Each render quantum asks it for 128 frames, which runs the device's clock forward;
// between quanta the page's input goes in and, about 30 times a second (4 when the page is hidden), the screen,
// the lights and any changed flash go out. After X0X's web/emu/worklet.js (charlesvestal/fm1-x0x, GPL-3.0).

// The flash the page keeps: storage.c's areas (projects, user presets and their FM6 patches, the user sample
// slots 0x97000..0xDFFFF; the autosave 0xE5000..0xE6FFF (1.2) and FM6's voice bank 0xE7000 (1.4.1); the settings and
// the second FM6 copy 0xFC000..0xFFFFF), only the sectors that hold something (an erased sector is all 0xFF). {offset: bytes}
export const STORE_AREAS = [[0x97000, 0xE0000], [0xE5000, 0xE8000], [0xFC000, 0x100000]];
export function storeSectors(nor) {
  const out = {};
  for (const [a, b] of STORE_AREAS)
    for (let off = a; off < b; off += 4096) {
      const s = nor.subarray(off, off + 4096);
      if (s.some((v) => v !== 0xFF)) out[off] = s.slice();
    }
  return out;
}
export function restoreSectors(nor, sectors) {
  for (const [k, v] of Object.entries(sectors || {})) {
    const off = +k, b = v instanceof Uint8Array ? v : new Uint8Array(v);
    if (STORE_AREAS.some(([a, e]) => off >= a && off + 4096 <= e && off % 4096 === 0) && b.length === 4096)
      nor.set(b, off);
  }
}

export const HOLD_MS = 24;

// The panel's knobs from a MIDI controller (the page's Web MIDI in): CC 20..26 turn SELECT, ALGORITHM, PRESETS,
// KNOB 1..4 (the encoder roles), a detent a step; CC 27 sets MASTER (a pot on the FM-1: absolute in every mode). The
// firmware's CC map (midi_control.c) has none of them, so they stay here. mode, as the controller sends a turn:
//   abs  absolute (the default): by how far the value moves, so it takes over from anywhere without a jump; last:
//        the value each knob CC sent before (the first one only takes its place)
//   bin  relative, 64 +- n (65 = +1, 63 = -1)
//   twos relative, two's complement (1 = +1, 127 = -1)
//   sign relative, sign bit (1 = +1, 65 = -1)
// -> {role, n} | {master: 0..1023} | null (not one of them: on to the firmware)
export const KNOB_CC = 20, MASTER_CC = 27, KNOB_MODES = ["abs", "bin", "twos", "sign"];
export function midiKnob(last, cc, value, mode = "abs") {
  if (cc === MASTER_CC) return { master: Math.round(value * 1023 / 127) };
  const role = cc - KNOB_CC;
  if (role < 0 || role >= 7) return null;
  if (mode === "bin") return { role, n: value - 64 };
  if (mode === "twos") return { role, n: value < 64 ? value : value - 128 };
  if (mode === "sign") return { role, n: value < 64 ? value : 64 - value };
  const was = last[role];
  last[role] = value;
  return { role, n: was === undefined ? 0 : value - was };
}

if (typeof registerProcessor === "function") {
  const clock = globalThis.performance ? () => globalThis.performance.now() : () => Date.now();
  class MelodeeTess extends AudioWorkletProcessor {
    constructor() {
      super();
      this.ex = null;
      this.sentDraws = -1;
      this.sentWrites = -1;
      this.sentLeds = "";
      this.lastFrame = 0;
      this.period = 1 / 30;
      this.busy = 0;
      this.frames = 0;
      this.queue = [];                                // button / key changes, each held >= HOLD_MS of device time
      this.nextOk = 0;
      this.stemsRec = false;
      this.stemBuf = null;
      this.stemPos = 0;
      this.midiOutOn = false;
      this.sentMidiState = -1;
      this.sentPairState = -1;
      this.port.onmessage = (e) => this.onMessage(e.data);
    }

    initStemBuf() {
      const N = 4096;
      this.stemBuf = {
        l: new Float32Array(N), r: new Float32Array(N),
        t: [new Float32Array(N), new Float32Array(N), new Float32Array(N), new Float32Array(N)]
      };
      this.stemPos = 0;
    }

    flushStemBuf() {
      if (!this.stemBuf || this.stemPos === 0) return;
      const n = this.stemPos;
      const l = this.stemBuf.l.slice(0, n);
      const r = this.stemBuf.r.slice(0, n);
      const t = this.stemBuf.t.map((b) => b.slice(0, n));
      this.stemPos = 0;
      this.port.postMessage(
        { type: "stemChunk", n, l, r, t },
        [l.buffer, r.buffer, t[0].buffer, t[1].buffer, t[2].buffer, t[3].buffer]
      );
    }

    readEngineNames() {
      const ex = this.ex;
      if (!ex || !ex.web_track_engine_name) return ["T1", "T2", "T3", "T4"];
      const out = [];
      for (let tr = 0; tr < 4; tr++) {
        const ptr = ex.web_track_engine_name(tr);
        const mem = new Uint8Array(ex.memory.buffer, ptr, 16);
        let s = "";
        for (let i = 0; i < 16 && mem[i]; i++) s += String.fromCharCode(mem[i]);
        out.push(s || `T${tr + 1}`);
      }
      return out;
    }

    async onMessage(m) {
      if (m.type === "load") {
        try {
          const { instance } = await WebAssembly.instantiate(m.wasm, {});
          const ex = instance.exports;
          ex._initialize();
          ex.web_nor_erase();
          restoreSectors(new Uint8Array(ex.memory.buffer, ex.web_nor(), ex.web_nor_size()), m.sectors);
          ex.web_master(m.master ?? 700);
          ex.web_boot();
          this.ex = ex;
          this.sentWrites = ex.web_flash_writes_count();
          this.port.postMessage({
            type: "ready",
            rate: ex.web_sample_rate(),
            hasStems: !!ex.web_stems_enable,
            hasMidiOut: !!ex.web_midi_out_pop
          });
        } catch (err) {
          this.port.postMessage({ type: "error", message: String(err && err.message || err) });
        }
        return;
      }
      const ex = this.ex;
      if (!ex) return;
      if (m.type === "buttons" || m.type === "keys") this.queue.push(m);
      else if (m.type === "enc") ex.web_enc(m.role, m.n | 0);
      else if (m.type === "master") ex.web_master(m.value | 0);
      else if (m.type === "midi") ex.web_midi(m.data[0] | 0, m.data[1] | 0, m.data[2] | 0);
      else if (m.type === "midiOutEnable" && ex.web_midi_out_enable) {
        this.midiOutOn = !!m.on;
        ex.web_midi_out_enable(this.midiOutOn ? 1 : 0);
      } else if (m.type === "midiOutConfig" && ex.web_midi_out_config) {
        ex.web_midi_out_config(m.notes | 0, m.clockOut ? 1 : 0);
      } else if (m.type === "midiClockIn" && ex.web_midi_clock_in) {
        ex.web_midi_clock_in(m.ext ? 1 : 0);
      } else if (m.type === "stemsRec" && ex.web_stems_enable) {
        if (m.on) {
          this.initStemBuf();
          ex.web_stems_enable(1);
          this.stemsRec = true;
        } else {
          this.stemsRec = false;
          this.flushStemBuf();
          ex.web_stems_enable(0);
          this.stemBuf = null;
          this.port.postMessage({ type: "stemDone", engines: this.readEngineNames() });
        }
      }
      else if (m.type === "visible") this.period = m.on ? 1 / 30 : 1 / 4;
      else if (m.type === "demo" && ex.web_demo) ex.web_demo();   // melodee-tess
      else if (m.type === "playSlotA" && ex.web_demo) {            // tessella: slot A from the top, whatever was playing
        if (ex.web_playing()) { ex.web_demo(); this.playSlotA = 1; }   // (a stop request: started again once it took)
        else ex.web_demo();
      }
      else if (m.type === "slotGet" && ex.web_slot_get) {         // melodee-tess: a slot's record, for a .tsp file
        const n = ex.web_slot_get(m.slot | 0);
        this.port.postMessage({ type: "slot", slot: m.slot, bytes: new Uint8Array(ex.memory.buffer, ex.web_slot_buf(), n).slice() });
      } else if (m.type === "sysex" && ex.web_sysex_in) {         // tessella: the Sound Editor's SysEx (via the page)
        const b = m.bytes, cap = ex.web_sysex_in_size();
        this.edOn = 1;
        for (let at = 0; at < b.length; ) {                         // (whole frames per call: cut after an F7)
          let end = Math.min(b.length, at + cap);
          if (end < b.length) { const f7 = b.lastIndexOf(0xF7, end - 1); if (f7 >= at) end = f7 + 1; }
          new Uint8Array(ex.memory.buffer, ex.web_sysex_in_buf(), end - at).set(b.subarray(at, end));
          ex.web_sysex_in(end - at);
          at = end;
        }
        this.sysexOut();
      } else if (m.type === "songGet") {                          // tessella: the music as it is now, for a share link
        const n = ex.web_song_get ? ex.web_song_get() : 0;
        this.port.postMessage({ type: "song", bytes: new Uint8Array(ex.memory.buffer, ex.web_slot_buf(), n).slice() });
      } else if (m.type === "slotPut" && ex.web_slot_put) {        // .. and a .tsp file into a slot
        const b = m.bytes, ok = b.length <= ex.web_slot_buf_size();
        if (ok) new Uint8Array(ex.memory.buffer, ex.web_slot_buf(), b.length).set(b);
        this.port.postMessage({ type: "slotPut", slot: m.slot, ok: ok && ex.web_slot_put(m.slot | 0, b.length) === 0 });
      }
      else if (m.type === "ink" && ex.web_ink) {                   // the page's shell picker: the ink by name
        const name = String(m.name).slice(0, 15), buf = new Uint8Array(ex.memory.buffer, ex.web_ink_name(), name.length);
        for (let i = 0; i < name.length; i++) buf[i] = name.charCodeAt(i) & 0x7f;           // (ASCII names)
        ex.web_ink(name.length);
      } else if (m.type === "pairSet" && ex.web_pair_set) {        // tessella: DOUBLE / SPLIT track pairing
        ex.web_pair_set(m.pair | 0, m.mode | 0);
      }
    }

    publish() {
      const ex = this.ex, mem = ex.memory.buffer;
      const msg = { type: "frame" };
      const leds = [ex.web_lit_buttons(), ex.web_lit_keys(), ex.web_dim_buttons(), ex.web_dim_keys(), ex.web_dim_level(),
                    ex.web_breath_buttons(), ex.web_breath_keys(), ex.web_mid_keys ? ex.web_mid_keys() : 0];
      const an = ex.web_anim_levels ? ex.web_anim_levels() : 0;   // the power-on sweep: each LED's level
      const anim = an ? Array.from(new Uint8Array(mem, an, 41)) : null;
      const key = leds.join(",") + (anim ? ";" + anim.join(",") : "");
      if (key !== this.sentLeds) {
        this.sentLeds = key;
        msg.leds = leds;
        msg.anim = anim;
      }
      if (ex.web_midi_state) {
        const ms = ex.web_midi_state() >>> 0;
        if (ms !== this.sentMidiState) {
          this.sentMidiState = ms;
          msg.midiState = ms;
        }
      }
      if (ex.web_pair_state) {
        const ps = ex.web_pair_state() >>> 0;
        if (ps !== this.sentPairState) {
          this.sentPairState = ps;
          msg.pairState = ps;
        }
      }
      if (this.frames >= 44100) {                     // the share of real time spent running the device
        msg.load = this.busy / (this.frames / 44.1);
        this.busy = this.frames = 0;
      }
      const transfer = [];
      const draws = ex.web_screen_draws();
      if (draws !== this.sentDraws) {
        this.sentDraws = draws;
        msg.fb = new Uint16Array(mem, ex.web_screen(), 240 * 240).slice();
        transfer.push(msg.fb.buffer);
      }
      const writes = ex.web_flash_writes_count();
      if (writes !== this.sentWrites) {               // a save is done within one main-loop pass: whole here
        this.sentWrites = writes;
        msg.sectors = storeSectors(new Uint8Array(mem, ex.web_nor(), ex.web_nor_size()));
      }
      if (msg.leds || msg.fb || msg.sectors || msg.load !== undefined || msg.midiState !== undefined || msg.pairState !== undefined)
        this.port.postMessage(msg, transfer);
    }

    // A click's down and up can arrive within one render quantum, but the FM-1's contacts never close for less than
    // its debounce, and the UI reads them once a frame: each change of the buttons or the keys stays HOLD_MS of the
    // device's time before the next one goes in (a tap: down for a frame and more, then up).
    input() {
      const ex = this.ex, now = ex.web_now_ms();
      while (this.queue.length && now - this.nextOk >= 0) {
        const m = this.queue.shift();
        if (m.type === "buttons") ex.web_buttons(m.mask >>> 0);
        else ex.web_keys(m.mask >>> 0);
        this.nextOk = now + HOLD_MS;
      }
    }

    sysexOut() {                                                    // tessella: the engine's answers and pushes
      const ex = this.ex, n = ex.web_sysex_out();
      if (n) this.port.postMessage({ type: "sysexOut", bytes: new Uint8Array(ex.memory.buffer, ex.web_sysex_out_buf(), n).slice() });
    }

    process(inputs, outputs) {
      const ex = this.ex;
      if (!ex) return true;
      if (this.queue.length) this.input();
      const out = outputs[0], n = out[0].length;
      const t0 = clock();
      ex.web_render(n);
      if (this.playSlotA && !ex.web_playing()) { this.playSlotA = 0; ex.web_demo(); }
      if (this.edOn) this.sysexOut();                            // (WATCH pushes: a knob turned in the Studio)
      const playing = ex.web_playing();                          // tessella: tell the page when play starts / stops
      if (playing !== this.wasPlaying) { this.wasPlaying = playing; this.port.postMessage({ type: "playing", on: !!playing }); }
      this.busy += clock() - t0;
      this.frames += n;
      const mem = ex.memory.buffer;
      const outL = new Float32Array(mem, ex.web_out_l(), n);
      const outR = new Float32Array(mem, ex.web_out_r(), n);
      out[0].set(outL);
      if (out[1]) out[1].set(outR);

      // Drain MIDI OUT every quantum (~2.9 ms) for tight note & 24-PPQN clock timing
      if (this.midiOutOn && ex.web_midi_out_avail && ex.web_midi_out_avail() > 0) {
        const packets = [];
        let pkt;
        while ((pkt = ex.web_midi_out_pop() >>> 0) !== 0) packets.push(pkt);
        if (packets.length) this.port.postMessage({ type: "midiOut", packets });
      }

      // Sample-accurate 4-track + stereo master stem buffering
      if (this.stemsRec && this.stemBuf && ex.web_out_stem) {
        const pos = this.stemPos;
        if (pos + n <= this.stemBuf.l.length) {
          this.stemBuf.l.set(outL, pos);
          this.stemBuf.r.set(outR, pos);
          for (let tr = 0; tr < 4; tr++) {
            this.stemBuf.t[tr].set(new Float32Array(mem, ex.web_out_stem(tr), n), pos);
          }
          this.stemPos = pos + n;
          if (this.stemPos >= this.stemBuf.l.length) this.flushStemBuf();
        }
      }

      if (currentTime - this.lastFrame >= this.period) {
        this.lastFrame = currentTime;
        this.publish();
      }
      return true;
    }
  }
  registerProcessor("melodee-tess", MelodeeTess);
}
