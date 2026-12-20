// Real media for the artifacts run: photos and a video from ffmpeg's own
// sources, and a 3D model written as a .glb from scratch.
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";

const ff = (...args) => execFileSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", ...args], { stdio: "ignore" });

/** Six large JPEG "photos": fractal and gradient fields, each different. */
export function photos(dir) {
  const sources = [
    "mandelbrot=size=2400x1600:start_x=-0.743643887037151:start_y=0.13182590420533:start_scale=0.005:end_scale=0.005:inner=convergence",
    "gradients=size=2400x1600:c0=0x1d3557:c1=0xe76f51:c2=0xf4a261:c3=0x2a9d8f:nb_colors=4:seed=7:type=radial",
    "mandelbrot=size=2400x1600:start_x=-0.16:start_y=1.0405:start_scale=0.03:end_scale=0.03:inner=period",
    "gradients=size=2400x1600:c0=0x0b132b:c1=0x5bc0be:c2=0xffd166:nb_colors=3:seed=21:type=spiral",
    "mandelbrot=size=2400x1600:start_x=-1.25066:start_y=0.02012:start_scale=0.0017:end_scale=0.0017:inner=mincol",
    "gradients=size=2400x1600:c0=0x2b2d42:c1=0xef233c:c2=0xedf2f4:c3=0x8d99ae:nb_colors=4:seed=3:type=circular",
  ];
  return sources.map((src, i) => {
    const out = join(dir, `site-${i + 1}.jpg`);
    ff("-f", "lavfi", "-i", src, "-frames:v", "1", "-q:v", "2", out);
    return out;
  });
}

/** A 1080p H.264 clip with sound, high bitrate so the artifact is heavy. */
export function video(dir) {
  const out = join(dir, "flyover.mp4");
  ff(
    "-f", "lavfi", "-i", "gradients=size=1920x1080:rate=30:speed=0.03:nb_colors=5:seed=4:c0=0x1d3557:c1=0xe76f51:c2=0xf4a261:c3=0x2a9d8f:c4=0xe0b75b,noise=alls=10:allf=t,drawgrid=w=120:h=120:t=1:c=white@0.12",
    "-f", "lavfi", "-i", "sine=frequency=220:sample_rate=48000",
    "-t", "12", "-c:v", "libx264", "-preset", "veryfast", "-b:v", "16M", "-maxrate", "16M", "-bufsize", "32M", "-pix_fmt", "yuv420p",
    "-c:a", "aac", "-b:a", "128k", "-shortest", "-movflags", "+faststart", out,
  );
  return out;
}

/** A torus knot as a binary glTF: positions, normals and indices, one metallic material. */
export function model(dir) {
  const P = 2, Q = 3, tubular = 360, radial = 48, R = 1, r = 0.34;
  const curve = (u) => {
    const cu = Math.cos(u), su = Math.sin(u), qu = (Q / P) * u, cs = Math.cos(qu);
    return [R * (2 + cs) * 0.5 * cu, R * (2 + cs) * su * 0.5, R * Math.sin(qu) * 0.5];
  };
  const pos = [], nor = [], idx = [];
  const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
  const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
  const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const norm = (a) => { const l = Math.hypot(...a) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
  for (let i = 0; i <= tubular; i++) {
    const u = (i / tubular) * P * Math.PI * 2;
    const p1 = curve(u), p2 = curve(u + 0.01);
    const T = sub(p2, p1), N = add(p2, p1), B = norm(cross(T, N)), Nn = norm(cross(B, T));
    for (let j = 0; j <= radial; j++) {
      const v = (j / radial) * Math.PI * 2, cx = -r * Math.cos(v), cy = r * Math.sin(v);
      const p = [p1[0] + cx * Nn[0] + cy * B[0], p1[1] + cx * Nn[1] + cy * B[1], p1[2] + cx * Nn[2] + cy * B[2]];
      pos.push(...p);
      nor.push(...norm(sub(p, p1)));
    }
  }
  for (let j = 1; j <= tubular; j++) {
    for (let i = 1; i <= radial; i++) {
      const a = (radial + 1) * (j - 1) + (i - 1), b = (radial + 1) * j + (i - 1), c = (radial + 1) * j + i, d = (radial + 1) * (j - 1) + i;
      idx.push(a, b, d, b, c, d);
    }
  }
  const posBuf = Buffer.from(new Float32Array(pos).buffer);
  const norBuf = Buffer.from(new Float32Array(nor).buffer);
  const idxBuf = Buffer.from(new Uint32Array(idx).buffer);
  const bin = Buffer.concat([posBuf, norBuf, idxBuf]);
  const min = [0, 1, 2].map((k) => Math.min(...pos.filter((_, i) => i % 3 === k)));
  const max = [0, 1, 2].map((k) => Math.max(...pos.filter((_, i) => i % 3 === k)));
  const gltf = {
    asset: { version: "2.0", generator: "feynest artifacts e2e" },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0, name: "Knot" }],
    meshes: [{ name: "Knot", primitives: [{ attributes: { POSITION: 0, NORMAL: 1 }, indices: 2, material: 0 }] }],
    materials: [{ name: "Brass", pbrMetallicRoughness: { baseColorFactor: [0.88, 0.7, 0.36, 1], metallicFactor: 0.9, roughnessFactor: 0.28 } }],
    buffers: [{ byteLength: bin.length }],
    bufferViews: [
      { buffer: 0, byteOffset: 0, byteLength: posBuf.length, target: 34962 },
      { buffer: 0, byteOffset: posBuf.length, byteLength: norBuf.length, target: 34962 },
      { buffer: 0, byteOffset: posBuf.length + norBuf.length, byteLength: idxBuf.length, target: 34963 },
    ],
    accessors: [
      { bufferView: 0, componentType: 5126, count: pos.length / 3, type: "VEC3", min, max },
      { bufferView: 1, componentType: 5126, count: nor.length / 3, type: "VEC3" },
      { bufferView: 2, componentType: 5125, count: idx.length, type: "SCALAR" },
    ],
  };
  const pad = (b, fill) => (b.length % 4 ? Buffer.concat([b, Buffer.alloc(4 - (b.length % 4), fill)]) : b);
  const json = pad(Buffer.from(JSON.stringify(gltf)), 0x20);
  const body = pad(bin, 0);
  const header = Buffer.alloc(12);
  header.writeUInt32LE(0x46546c67, 0);
  header.writeUInt32LE(2, 4);
  header.writeUInt32LE(12 + 8 + json.length + 8 + body.length, 8);
  const chunk = (b, type) => { const h = Buffer.alloc(8); h.writeUInt32LE(b.length, 0); h.writeUInt32LE(type, 4); return Buffer.concat([h, b]); };
  const out = join(dir, "knot.glb");
  writeFileSync(out, Buffer.concat([header, chunk(json, 0x4e4f534a), chunk(body, 0x004e4942)]));
  return out;
}
