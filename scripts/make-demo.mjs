// 生成示例片段：用 Chromium 的 Canvas 动画 + MediaRecorder 录制 12 秒 720p VP8 WebM，
// 再用 ffmpeg 重封装写入时长信息。画面为原创的「放学后的天台」黄昏剪影，不含任何烧录文字。
// 用法：npm run demo:build
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { importPlaywright, findChromium, findFfmpeg } from './browser-env.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT_DIR = path.resolve(__dirname, '../public/demo');
const OUT_FILE = path.join(OUT_DIR, 'demo.webm');
const DURATION = 12;

// 这个函数会被序列化后在浏览器里执行，必须自包含。
async function recordDemo(duration) {
  const W = 1280, H = 720, TAU = Math.PI * 2;
  document.documentElement.style.cssText = 'margin:0;background:#000;overflow:hidden';
  document.body.style.cssText = 'margin:0;background:#000';
  const canvas = document.createElement('canvas');
  canvas.width = W; canvas.height = H;
  document.body.appendChild(canvas);
  const ctx = canvas.getContext('2d', { alpha: false });

  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
  const lerp = (a, b, k) => a + (b - a) * k;
  const smooth = (k) => { k = clamp(k, 0, 1); return k * k * (3 - 2 * k); };
  const ramp = (t, a, b) => smooth((t - a) / (b - a));
  const rnd = (n) => { const x = Math.sin(n * 127.1 + 311.7) * 43758.5453123; return x - Math.floor(x); };
  const hex = (h) => { const n = parseInt(h.slice(1), 16); return [(n >> 16) & 255, (n >> 8) & 255, n & 255]; };
  const mix = (a, b, k) => {
    const A = hex(a), B = hex(b);
    return `rgb(${Math.round(lerp(A[0], B[0], k))},${Math.round(lerp(A[1], B[1], k))},${Math.round(lerp(A[2], B[2], k))})`;
  };
  const DARK = '#13101c', DARK2 = '#1a1526', HAIR = '#16121f';
  const EDGE = 'rgba(255,172,104,0.62)';
  const SKY_BASE = 612;

  // ---------- 预生成场景元素 ----------
  const stars = Array.from({ length: 96 }, (_, i) => ({
    x: rnd(i + 1) * W, y: 18 + rnd(i + 101) * 330, r: 0.55 + rnd(i + 201) * 1.35,
    ph: rnd(i + 301) * TAU, sp: 0.7 + rnd(i + 401) * 1.8, at: 2.8 + rnd(i + 501) * 6.4,
  }));
  const clouds = [
    { x: 150, y: 118, s: 1.3, sp: 9, a: 0.20 }, { x: 520, y: 86, s: 0.9, sp: 6, a: 0.15 },
    { x: 980, y: 128, s: 1.45, sp: 11, a: 0.21 }, { x: 1190, y: 228, s: 1.0, sp: 8, a: 0.25 },
    { x: 300, y: 246, s: 1.15, sp: 10, a: 0.22 }, { x: 760, y: 270, s: 1.3, sp: 13, a: 0.26 },
    { x: 30, y: 300, s: 1.15, sp: 7, a: 0.24 }, { x: 1080, y: 330, s: 1.0, sp: 9, a: 0.22 },
  ];
  const farBuildings = [];
  for (let x = -30, i = 0; x < W + 40; i++) {
    const w = 32 + rnd(i + 900) * 48, h = 38 + rnd(i + 950) * 70;
    farBuildings.push({ x, w, h, seed: i });
    x += w - 3;
  }
  const nearBuildings = [];
  for (let x = -46, i = 0; x < W + 60; i++) {
    const w = 48 + rnd(i + 1200) * 74, h = 56 + rnd(i + 1300) * 112;
    const b = { x, w, h, seed: i, antenna: rnd(i + 1400) > 0.62, windows: [] };
    const cols = Math.max(1, Math.floor((w - 14) / 12)), rows = Math.max(1, Math.floor((h - 16) / 15));
    for (let c = 0; c < cols; c++) {
      for (let r = 0; r < rows; r++) {
        const k = rnd(i * 17.3 + c * 3.1 + r * 7.7 + 41);
        if (k < 0.40) b.windows.push({
          dx: 8 + c * 12, dy: 10 + r * 15, w: 4.2, h: 6.2,
          base: k < 0.16, on: 4.6 + rnd(k * 999 + i) * 7, ph: rnd(k * 333 + c) * TAU,
        });
      }
    }
    nearBuildings.push(b);
    x += w + 1 + rnd(i + 1500) * 8;
  }
  const farWindows = [];
  farBuildings.forEach((b, i) => {
    const cols = Math.max(1, Math.floor((b.w - 12) / 13)), rows = Math.max(1, Math.floor((b.h - 14) / 14));
    for (let c = 0; c < cols; c++) for (let r = 0; r < rows; r++) {
      if (rnd(i * 29.7 + c * 5.3 + r * 9.1) < 0.17) farWindows.push({ x: b.x + 7 + c * 13, y: SKY_BASE - b.h + 9 + r * 14, ph: rnd(i + c + r) * TAU });
    }
  });
  const motes = Array.from({ length: 38 }, (_, i) => ({
    x: rnd(i + 2101) * W, y: 110 + rnd(i + 2201) * 520, r: 0.8 + rnd(i + 2301) * 2.1,
    sp: 5 + rnd(i + 2401) * 14, ph: rnd(i + 2501) * TAU, a: 0.18 + rnd(i + 2601) * 0.45,
  }));
  const leaves = Array.from({ length: 11 }, (_, i) => ({
    x0: rnd(i + 3101) * (W + 500), y: 260 + rnd(i + 3201) * 420, sp: 55 + rnd(i + 3301) * 70,
    size: 5 + rnd(i + 3401) * 5, ph: rnd(i + 3501) * TAU, rs: (rnd(i + 3601) - 0.5) * 4,
    delay: 1.2 + rnd(i + 3701) * 4.5, warm: rnd(i + 3801) > 0.4,
  }));

  // ---------- 绘制辅助 ----------
  function drawCloud(c, t, p) {
    const cx = ((c.x + t * c.sp + 240) % (W + 480)) - 240;
    const col = c.y < 190 ? '255,176,170' : '255,206,166';
    ctx.save();
    ctx.shadowColor = `rgba(${col},${c.a * 1.5})`;
    ctx.shadowBlur = 26;
    ctx.fillStyle = `rgba(${col},${c.a})`;
    const s = c.s;
    ctx.beginPath(); ctx.ellipse(cx, c.y, 92 * s, 17 * s, 0, 0, TAU); ctx.fill();
    ctx.beginPath(); ctx.ellipse(cx - 46 * s, c.y + 8 * s, 52 * s, 12 * s, 0, 0, TAU); ctx.fill();
    ctx.beginPath(); ctx.ellipse(cx + 58 * s, c.y + 7 * s, 62 * s, 13 * s, 0, 0, TAU); ctx.fill();
    ctx.beginPath(); ctx.ellipse(cx + 6 * s, c.y - 9 * s, 44 * s, 11 * s, 0, 0, TAU); ctx.fill();
    ctx.restore();
  }

  function drawBird(x, y, s, flap, alpha) {
    ctx.save();
    ctx.translate(x, y); ctx.scale(s, s);
    ctx.strokeStyle = `rgba(22,16,38,${alpha})`;
    ctx.lineWidth = 2.2; ctx.lineCap = 'round';
    const w = Math.sin(flap) * 6;
    ctx.beginPath();
    ctx.moveTo(-13, -w * 0.4);
    ctx.quadraticCurveTo(-6, -7 - w * 0.5, 0, 0);
    ctx.quadraticCurveTo(6, -7 - w * 0.5, 13, -w * 0.4);
    ctx.stroke();
    ctx.restore();
  }

  function drawGirl(x, baseY, s, t) {
    const bob = Math.sin(t * 1.7) * 1.3;
    const windAmp = 1 + 0.55 * ramp(t, 3.3, 4.3) - 0.25 * ramp(t, 9.2, 11);
    const sway = (Math.sin(t * 2.15) * 7 + Math.sin(t * 1.07 + 0.6) * 3) * windAmp;
    const look = ramp(t, 9.5, 10.7);
    const hx = lerp(0, 6, look);
    const hy = -262 + Math.sin(t * 1.7 + 0.4) * 0.7;
    const tuck = ramp(t, 4.4, 5.25) * (1 - ramp(t, 7.3, 8.15));
    ctx.save();
    ctx.translate(x, baseY + bob);
    ctx.scale(s, s);

    // 地面投影
    ctx.fillStyle = 'rgba(4,3,10,0.5)';
    ctx.beginPath(); ctx.ellipse(0, 2, 62, 12, 0, 0, TAU); ctx.fill();

    // 书包（靠背侧）
    ctx.fillStyle = DARK2;
    ctx.beginPath(); ctx.roundRect(-50, -228, 34, 68, 10); ctx.fill();
    ctx.strokeStyle = 'rgba(255,170,105,0.22)'; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.moveTo(-46, -164); ctx.lineTo(-46, -214); ctx.stroke();

    // 左臂（身后）
    ctx.strokeStyle = DARK; ctx.lineCap = 'round'; ctx.lineJoin = 'round'; ctx.lineWidth = 12;
    ctx.beginPath(); ctx.moveTo(-24, -226); ctx.quadraticCurveTo(-38, -190, -32 + Math.sin(t * 1.7 + 1) * 2, -150); ctx.stroke();

    // 腿与鞋
    ctx.strokeStyle = DARK; ctx.lineWidth = 13;
    ctx.beginPath(); ctx.moveTo(-14, -112); ctx.lineTo(-21, -10); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(10, -112); ctx.lineTo(17, -8); ctx.stroke();
    ctx.fillStyle = DARK;
    ctx.beginPath(); ctx.ellipse(-25, -4, 15, 6, -0.05, 0, TAU); ctx.fill();
    ctx.beginPath(); ctx.ellipse(21, -2, 15, 6, 0.02, 0, TAU); ctx.fill();
    ctx.strokeStyle = 'rgba(255,170,105,0.38)'; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.moveTo(17, -106); ctx.lineTo(23, -16); ctx.stroke();

    // 裙子
    ctx.fillStyle = DARK;
    ctx.beginPath();
    ctx.moveTo(-21, -168); ctx.lineTo(21, -168);
    ctx.lineTo(42 + sway * 0.22, -94); ctx.quadraticCurveTo(18, -86, 0, -91);
    ctx.quadraticCurveTo(-18, -86, -42 + sway * 0.22, -94); ctx.closePath(); ctx.fill();
    ctx.strokeStyle = 'rgba(255,255,255,0.05)'; ctx.lineWidth = 1.5;
    for (const dx of [-16, 0, 16]) { ctx.beginPath(); ctx.moveTo(dx * 0.7, -162); ctx.lineTo(dx * 1.7, -94); ctx.stroke(); }
    ctx.strokeStyle = 'rgba(255,170,105,0.42)'; ctx.lineWidth = 2.2;
    ctx.beginPath(); ctx.moveTo(22, -164); ctx.lineTo(43 + sway * 0.22, -95); ctx.stroke();

    // 上身
    ctx.fillStyle = DARK;
    ctx.beginPath();
    ctx.moveTo(-25, -164); ctx.lineTo(-23, -222);
    ctx.quadraticCurveTo(-12, -238, 6, -235);
    ctx.quadraticCurveTo(22, -232, 26, -216); ctx.lineTo(23, -164); ctx.closePath(); ctx.fill();
    // 水手领与领结
    ctx.fillStyle = '#221b31';
    ctx.beginPath(); ctx.moveTo(-21, -233); ctx.quadraticCurveTo(0, -216, 22, -230); ctx.lineTo(18, -211);
    ctx.quadraticCurveTo(0, -198, -18, -212); ctx.closePath(); ctx.fill();
    ctx.fillStyle = '#2d2038';
    ctx.beginPath(); ctx.moveTo(0, -208); ctx.lineTo(-9, -198); ctx.lineTo(0, -200); ctx.lineTo(9, -198); ctx.closePath(); ctx.fill();
    // 肩带
    ctx.strokeStyle = 'rgba(255,170,105,0.16)'; ctx.lineWidth = 4;
    ctx.beginPath(); ctx.moveTo(-17, -228); ctx.lineTo(13, -174); ctx.stroke();

    // 脖子与头
    ctx.fillStyle = DARK;
    ctx.fillRect(hx - 6, hy + 14, 12, 16);
    ctx.beginPath(); ctx.arc(hx, hy, 21, 0, TAU); ctx.fill();

    // 长发：头顶发片 + 随风飘动的马尾
    ctx.fillStyle = HAIR;
    ctx.beginPath();
    ctx.moveTo(hx - 21, hy - 2);
    ctx.quadraticCurveTo(hx - 27, hy - 24, hx - 4, hy - 26);
    ctx.quadraticCurveTo(hx + 20, hy - 26, hx + 22, hy - 6);
    ctx.quadraticCurveTo(hx + 14, hy - 16, hx - 2, hy - 15);
    ctx.quadraticCurveTo(hx - 13, hy - 13, hx - 16, hy + 4);
    ctx.closePath(); ctx.fill();
    ctx.beginPath();
    ctx.moveTo(hx - 15, hy - 16);
    ctx.quadraticCurveTo(hx - 46, hy - 6, hx - 52 + sway, hy + 42);
    ctx.quadraticCurveTo(hx - 56 + sway * 1.45, hy + 68, hx - 41 + sway * 1.65, hy + 88);
    ctx.quadraticCurveTo(hx - 43 + sway * 1.05, hy + 56, hx - 25 + sway * 0.45, hy + 20);
    ctx.quadraticCurveTo(hx - 19, hy + 6, hx - 15, hy - 16);
    ctx.closePath(); ctx.fill();
    ctx.strokeStyle = 'rgba(255,166,110,0.30)'; ctx.lineWidth = 1.8;
    ctx.beginPath();
    ctx.moveTo(hx - 24, hy - 16); ctx.quadraticCurveTo(hx - 44, hy - 2, hx - 47 + sway, hy + 40);
    ctx.quadraticCurveTo(hx - 50 + sway * 1.3, hy + 60, hx - 42 + sway * 1.58, hy + 78);
    ctx.stroke();

    // 右臂：放下时握着肩带，起风时抬手整理头发
    const restElbow = [34, -198], restHand = [12, -182];
    const upElbow = [47, -236], upHand = [hx + 14, hy - 1];
    const ex = lerp(restElbow[0], upElbow[0], tuck), ey = lerp(restElbow[1], upElbow[1], tuck);
    const px = lerp(restHand[0], upHand[0], tuck), py = lerp(restHand[1], upHand[1], tuck);
    ctx.strokeStyle = DARK; ctx.lineWidth = 11.5; ctx.lineCap = 'round'; ctx.lineJoin = 'round';
    ctx.beginPath(); ctx.moveTo(23, -224); ctx.lineTo(ex, ey); ctx.lineTo(px, py); ctx.stroke();
    ctx.fillStyle = DARK; ctx.beginPath(); ctx.arc(px, py, 6.4, 0, TAU); ctx.fill();

    // 暖色轮廓光
    ctx.strokeStyle = EDGE; ctx.lineWidth = 2.3; ctx.lineCap = 'round';
    ctx.beginPath(); ctx.arc(hx, hy, 21, -0.92, 0.86); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(25.2, -216); ctx.lineTo(23, -166); ctx.stroke();
    ctx.strokeStyle = 'rgba(255,170,105,0.34)'; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.moveTo(23, -224); ctx.quadraticCurveTo(lerp(34, 45, tuck), lerp(-206, -234, tuck), lerp(28, 46, tuck), lerp(-190, -242, tuck)); ctx.stroke();
    ctx.restore();
  }

  function drawBoy(x, baseY, s, t) {
    const bob = Math.sin(t * 1.55 + 1.2) * 1.4;
    const e = ramp(t, 6.05, 6.85) * (1 - ramp(t, 8.95, 9.7));
    const look = ramp(t, 9.75, 10.9);
    const hx = lerp(4, -6, look);
    const hy = -276 - e * 3 + Math.sin(t * 1.55 + 1.6) * 0.6;
    ctx.save();
    ctx.translate(x, baseY + bob);
    ctx.scale(s, s);

    ctx.fillStyle = 'rgba(4,3,10,0.5)';
    ctx.beginPath(); ctx.ellipse(0, 2, 66, 12, 0, 0, TAU); ctx.fill();

    // 双肩包
    ctx.fillStyle = DARK2;
    ctx.beginPath(); ctx.roundRect(-52, -238, 36, 76, 11); ctx.fill();
    ctx.strokeStyle = 'rgba(255,170,105,0.22)'; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.moveTo(-48, -168); ctx.lineTo(-48, -222); ctx.stroke();

    // 左臂（靠女孩一侧，手插口袋）
    ctx.strokeStyle = DARK; ctx.lineCap = 'round'; ctx.lineJoin = 'round'; ctx.lineWidth = 13;
    ctx.beginPath(); ctx.moveTo(-25, -228); ctx.quadraticCurveTo(-40, -192, -27 + Math.sin(t * 1.55 + 2) * 1.5, -158); ctx.stroke();

    // 双腿与鞋
    ctx.strokeStyle = DARK; ctx.lineWidth = 23;
    ctx.beginPath(); ctx.moveTo(-14, -148); ctx.lineTo(-23, -14); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(12, -148); ctx.lineTo(20, -12); ctx.stroke();
    ctx.fillStyle = DARK;
    ctx.beginPath(); ctx.ellipse(-27, -4, 18, 7, -0.04, 0, TAU); ctx.fill();
    ctx.beginPath(); ctx.ellipse(25, -2, 18, 7, 0.03, 0, TAU); ctx.fill();
    ctx.strokeStyle = 'rgba(255,170,105,0.34)'; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.moveTo(22, -140); ctx.lineTo(28, -20); ctx.stroke();

    // 上衣
    ctx.fillStyle = DARK;
    ctx.beginPath();
    ctx.moveTo(-27, -158); ctx.lineTo(-30, -224);
    ctx.quadraticCurveTo(-22, -244, 2, -244);
    ctx.quadraticCurveTo(26, -243, 32, -224); ctx.lineTo(25, -158); ctx.closePath(); ctx.fill();
    // 衣领与书包带
    ctx.fillStyle = '#211a2e';
    ctx.beginPath(); ctx.moveTo(-8, -242); ctx.lineTo(4, -240); ctx.lineTo(12, -206); ctx.lineTo(-2, -216); ctx.closePath(); ctx.fill();
    ctx.strokeStyle = 'rgba(255,170,105,0.17)'; ctx.lineWidth = 4.5;
    ctx.beginPath(); ctx.moveTo(-17, -239); ctx.lineTo(17, -176); ctx.stroke();

    // 脖子与头
    ctx.fillStyle = DARK;
    ctx.fillRect(hx - 5, hy + 14, 15, 20);
    ctx.beginPath(); ctx.arc(hx, hy, 22, 0, TAU); ctx.fill();
    // 短发
    ctx.fillStyle = HAIR;
    ctx.beginPath();
    ctx.moveTo(hx - 23, hy + 2);
    ctx.quadraticCurveTo(hx - 27, hy - 19, hx - 9, hy - 23);
    ctx.lineTo(hx - 4, hy - 30); ctx.lineTo(hx + 1, hy - 23);
    ctx.quadraticCurveTo(hx + 17, hy - 25, hx + 23, hy - 10);
    ctx.quadraticCurveTo(hx + 25, hy - 1, hx + 21, hy + 5);
    ctx.quadraticCurveTo(hx + 15, hy - 12, hx, hy - 15);
    ctx.quadraticCurveTo(hx - 12, hy - 14, hx - 17, hy + 2);
    ctx.closePath(); ctx.fill();

    // 右臂：放下 → 抬起指向天边的星
    const re = [40, -198], rh = [33, -164];
    const ue = [60, -250], uh = [100, -282];
    const ex = lerp(re[0], ue[0], e), ey = lerp(re[1], ue[1], e);
    const px = lerp(rh[0], uh[0], e), py = lerp(rh[1], uh[1], e);
    ctx.strokeStyle = DARK; ctx.lineWidth = 13.5; ctx.lineCap = 'round'; ctx.lineJoin = 'round';
    ctx.beginPath(); ctx.moveTo(28, -228); ctx.lineTo(ex, ey); ctx.lineTo(px, py); ctx.stroke();
    ctx.fillStyle = DARK; ctx.beginPath(); ctx.arc(px, py, 7.5, 0, TAU); ctx.fill();
    if (e > 0.04) {
      ctx.globalAlpha = clamp(e * 1.5, 0, 1);
      ctx.lineWidth = 4.6;
      ctx.beginPath(); ctx.moveTo(px + 4, py - 3); ctx.lineTo(px + 19, py - 12); ctx.stroke();
      ctx.globalAlpha = 1;
    }

    // 暖色轮廓光
    ctx.strokeStyle = EDGE; ctx.lineWidth = 2.4; ctx.lineCap = 'round';
    ctx.beginPath(); ctx.arc(hx, hy, 22, -0.9, 0.82); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(31.4, -222); ctx.lineTo(25.5, -160); ctx.stroke();
    if (e > 0.05) {
      ctx.globalAlpha = clamp(e, 0, 1);
      ctx.strokeStyle = 'rgba(255,180,112,0.66)'; ctx.lineWidth = 2.1;
      ctx.beginPath(); ctx.moveTo(29, -233); ctx.lineTo(ex, ey - 6); ctx.lineTo(px, py - 8); ctx.stroke();
      ctx.globalAlpha = 1;
    }
    ctx.restore();
  }

  function drawScene(t) {
    const p = clamp(t / duration, 0, 1);
    // 天空
    const sky = ctx.createLinearGradient(0, 0, 0, 540);
    sky.addColorStop(0, mix('#131638', '#0d1030', p));
    sky.addColorStop(0.34, mix('#4b2a63', '#3b245b', p));
    sky.addColorStop(0.62, mix('#a24c71', '#8f4169', p));
    sky.addColorStop(0.82, mix('#ef835e', '#e57556', p));
    sky.addColorStop(1, mix('#ffcf8b', '#ffc07e', p));
    ctx.fillStyle = sky; ctx.fillRect(0, 0, W, 560);

    // 星星（随时间渐显）
    for (const s of stars) {
      const a = ramp(t, s.at, s.at + 2.2) * (0.5 + 0.5 * Math.sin(t * s.sp + s.ph));
      if (a <= 0.01) continue;
      ctx.fillStyle = `rgba(255,240,214,${(a * 0.85).toFixed(3)})`;
      ctx.beginPath(); ctx.arc(s.x, s.y, s.r, 0, TAU); ctx.fill();
    }
    // 长庚星（傍晚最亮的那颗）
    {
      const a = ramp(t, 6.15, 7.4);
      if (a > 0.01) {
        const tw = 0.78 + 0.22 * Math.sin(t * 2.6);
        const sx = 1088, sy = 128;
        const g = ctx.createRadialGradient(sx, sy, 0, sx, sy, 30);
        g.addColorStop(0, `rgba(255,248,224,${0.85 * a * tw})`); g.addColorStop(0.35, `rgba(255,224,170,${0.28 * a})`); g.addColorStop(1, 'rgba(255,220,170,0)');
        ctx.fillStyle = g; ctx.beginPath(); ctx.arc(sx, sy, 30, 0, TAU); ctx.fill();
        ctx.fillStyle = `rgba(255,250,235,${a})`; ctx.beginPath(); ctx.arc(sx, sy, 2.6, 0, TAU); ctx.fill();
        ctx.strokeStyle = `rgba(255,244,222,${0.55 * a * tw})`; ctx.lineWidth = 1.1;
        ctx.beginPath(); ctx.moveTo(sx - 11 * tw, sy); ctx.lineTo(sx + 11 * tw, sy); ctx.moveTo(sx, sy - 11 * tw); ctx.lineTo(sx, sy + 11 * tw); ctx.stroke();
      }
    }

    // 落日与光晕
    const sunX = 888, sunY = lerp(372, 446, smooth(p));
    const glow = ctx.createRadialGradient(sunX, sunY, 22, sunX, sunY, 470);
    glow.addColorStop(0, 'rgba(255,232,178,0.62)');
    glow.addColorStop(0.22, 'rgba(255,178,112,0.30)');
    glow.addColorStop(0.58, 'rgba(255,124,92,0.10)');
    glow.addColorStop(1, 'rgba(255,100,80,0)');
    ctx.fillStyle = glow; ctx.fillRect(0, 0, W, 600);
    const sun = ctx.createRadialGradient(sunX - 12, sunY - 14, 4, sunX, sunY, 58);
    sun.addColorStop(0, '#fff7e2'); sun.addColorStop(0.55, '#ffdc9a'); sun.addColorStop(1, '#ffa55f');
    ctx.fillStyle = sun; ctx.beginPath(); ctx.arc(sunX, sunY, 56, 0, TAU); ctx.fill();

    // 云
    for (const c of clouds) drawCloud(c, t, p);

    // 地平线暖光带
    const haze = ctx.createLinearGradient(0, 420, 0, 520);
    haze.addColorStop(0, 'rgba(255,190,128,0)');
    haze.addColorStop(0.55, `rgba(255,188,128,${0.34 - p * 0.08})`);
    haze.addColorStop(1, 'rgba(255,170,110,0)');
    ctx.fillStyle = haze; ctx.fillRect(0, 420, W, 100);

    // 飞鸟
    drawBird(-40 + (t - 0.4) * 150, 238 + Math.sin(t * 0.7) * 20 - (t - 0.4) * 6, 1.35, t * 8.2, ramp(t, 0.4, 1.2) * 0.85);
    drawBird(170 + (t - 1.8) * 108, 196 + Math.sin(t * 0.9 + 1) * 14 - (t - 1.8) * 3, 1.05, t * 9.1 + 1.2, ramp(t, 1.8, 2.6) * 0.8);
    drawBird(-60 + (t - 4.5) * 180, 172 + Math.sin(t * 0.8 + 2) * 16, 0.9, t * 9.8 + 2.1, ramp(t, 4.5, 5.3) * 0.72);

    // 远山
    ctx.fillStyle = mix('#6d3e6c', '#50305e', p);
    ctx.beginPath();
    ctx.moveTo(0, 486); ctx.lineTo(0, 452); ctx.lineTo(92, 428); ctx.lineTo(170, 454); ctx.lineTo(262, 420);
    ctx.lineTo(350, 448); ctx.lineTo(438, 432); ctx.lineTo(520, 458); ctx.lineTo(636, 438); ctx.lineTo(730, 462);
    ctx.lineTo(838, 446); ctx.lineTo(940, 466); ctx.lineTo(1054, 438); ctx.lineTo(1150, 460); ctx.lineTo(1236, 440);
    ctx.lineTo(W, 462); ctx.lineTo(W, 500); ctx.lineTo(0, 500); ctx.closePath(); ctx.fill();

    // 远景楼群
    ctx.fillStyle = mix('#5c335f', '#432a56', p);
    for (const b of farBuildings) ctx.fillRect(b.x, SKY_BASE - b.h * 0.94 - 26, b.w, b.h * 0.94 + 26);
    for (const w of farWindows) {
      ctx.fillStyle = `rgba(255,210,140,${(0.2 + 0.16 * Math.sin(t * 1.4 + w.ph)).toFixed(3)})`;
      ctx.fillRect(w.x, w.y - 26, 2.6, 3.8);
    }

    // 近景楼群与亮起的窗
    for (const b of nearBuildings) {
      const top = SKY_BASE - b.h;
      ctx.fillStyle = mix('#2a2042', '#1f1834', p);
      ctx.fillRect(b.x, top, b.w, b.h + 8);
      ctx.fillStyle = 'rgba(255,170,110,0.12)';
      ctx.fillRect(b.x, top, b.w, 1.6);
      if (b.antenna) {
        const ax = b.x + b.w * (0.25 + rnd(b.seed + 77) * 0.5), ah = 18 + rnd(b.seed + 88) * 30;
        ctx.strokeStyle = 'rgba(24,18,38,0.9)'; ctx.lineWidth = 2;
        ctx.beginPath(); ctx.moveTo(ax, top); ctx.lineTo(ax, top - ah); ctx.moveTo(ax - 5, top - ah + 8); ctx.lineTo(ax + 5, top - ah + 8); ctx.stroke();
        ctx.fillStyle = `rgba(255,110,90,${0.35 + 0.55 * Math.pow(0.5 + 0.5 * Math.sin(t * 2.4 + b.seed), 3)})`;
        ctx.beginPath(); ctx.arc(ax, top - ah - 1.5, 1.8, 0, TAU); ctx.fill();
      }
      for (const w of b.windows) {
        let a = 0;
        if (w.base) a = 0.34 + 0.08 * Math.sin(t * 1.1 + w.ph);
        else a = 0.78 * ramp(t, w.on - 0.8, w.on + 0.35) * (0.82 + 0.18 * Math.sin(t * 1.9 + w.ph));
        if (a <= 0.01) continue;
        ctx.fillStyle = `rgba(255,208,138,${a.toFixed(3)})`;
        ctx.fillRect(b.x + w.dx, top + w.dy, w.w, w.h);
      }
    }

    // 天台地面
    const floor = ctx.createLinearGradient(0, 610, 0, H);
    floor.addColorStop(0, mix('#251e32', '#1e182b', p)); floor.addColorStop(1, '#0b0a12');
    ctx.fillStyle = floor; ctx.fillRect(0, 610, W, H - 610);
    // 地面反射的余晖
    ctx.save();
    ctx.translate(sunX, 624); ctx.scale(1, 0.16);
    const refl = ctx.createRadialGradient(0, 0, 10, 0, 0, 360);
    refl.addColorStop(0, `rgba(255,172,104,${0.42 - p * 0.1})`); refl.addColorStop(0.5, 'rgba(255,140,90,0.12)'); refl.addColorStop(1, 'rgba(255,130,90,0)');
    ctx.fillStyle = refl; ctx.beginPath(); ctx.arc(0, 0, 360, 0, TAU); ctx.fill();
    ctx.restore();
    // 地面透视缝
    ctx.strokeStyle = 'rgba(255,255,255,0.035)'; ctx.lineWidth = 1.2;
    for (let i = -6; i <= 6; i++) {
      ctx.beginPath(); ctx.moveTo(W / 2 + i * 90, 610); ctx.lineTo(W / 2 + i * 300, H); ctx.stroke();
    }
    ctx.beginPath(); ctx.moveTo(0, 660); ctx.lineTo(W, 660); ctx.stroke();
    // 天台边缘
    ctx.fillStyle = 'rgba(255,170,110,0.16)'; ctx.fillRect(0, 610, W, 2);

    // 左侧楼梯间与天线
    ctx.fillStyle = '#171320';
    ctx.beginPath(); ctx.roundRect(36, 532, 198, 84, 3); ctx.fill();
    ctx.fillStyle = '#1d1829'; ctx.fillRect(28, 526, 214, 9);
    ctx.fillStyle = 'rgba(255,170,110,0.18)'; ctx.fillRect(28, 526, 214, 1.6);
    ctx.fillStyle = '#0e0c16'; ctx.beginPath(); ctx.roundRect(92, 562, 48, 54, 2); ctx.fill();
    ctx.fillStyle = 'rgba(255,170,110,0.14)'; ctx.fillRect(136, 562, 2, 54);
    // 小窗
    ctx.fillStyle = `rgba(255,196,122,${0.35 + 0.25 * ramp(t, 7.2, 8.4)})`;
    ctx.fillRect(194, 566, 18, 14);
    ctx.strokeStyle = '#171320'; ctx.lineWidth = 2; ctx.strokeRect(194, 566, 18, 14);
    // 天线
    ctx.strokeStyle = '#14111d'; ctx.lineWidth = 4; ctx.lineCap = 'round';
    ctx.beginPath(); ctx.moveTo(218, 526); ctx.lineTo(218, 404); ctx.stroke();
    ctx.lineWidth = 2.6;
    ctx.beginPath(); ctx.moveTo(198, 430); ctx.lineTo(238, 430); ctx.moveTo(202, 448); ctx.lineTo(234, 448); ctx.moveTo(207, 466); ctx.lineTo(229, 466); ctx.stroke();
    // 楼顶通风管
    ctx.fillStyle = '#14111d'; ctx.beginPath(); ctx.roundRect(16, 566, 14, 50, 2); ctx.fill();

    // 栏杆（在人物身后）
    ctx.fillStyle = '#191522';
    ctx.beginPath(); ctx.roundRect(238, 545, W - 238, 7, 3.5); ctx.fill();
    ctx.globalAlpha = 0.55; ctx.fillStyle = 'rgba(255,172,110,0.34)';
    ctx.fillRect(240, 545, W - 240, 1.6); ctx.globalAlpha = 1;
    ctx.fillStyle = '#15121f';
    ctx.fillRect(238, 584, W - 238, 5);
    for (let x = 268; x < W + 20; x += 104) ctx.fillRect(x, 548, 5.5, 64);
    // 右侧水塔剪影
    ctx.fillStyle = '#14111d';
    ctx.beginPath(); ctx.roundRect(1178, 492, 86, 66, 8); ctx.fill();
    ctx.fillRect(1186, 556, 7, 56); ctx.fillRect(1249, 556, 7, 56);
    ctx.fillStyle = 'rgba(255,170,110,0.2)'; ctx.fillRect(1180, 505, 2, 40);
    ctx.beginPath(); ctx.moveTo(1168, 496); ctx.lineTo(1221, 474); ctx.lineTo(1276, 496); ctx.closePath(); ctx.fillStyle = '#12101b'; ctx.fill();

    // 人物
    drawGirl(512, 648, 1.03, t);
    drawBoy(792, 646, 1.12, t);

    // 前景光尘
    for (const m of motes) {
      const x = ((m.x - t * m.sp + Math.sin(t * 0.7 + m.ph) * 16) % (W + 80) + (W + 80)) % (W + 80) - 40;
      const y = m.y + Math.sin(t * 0.85 + m.ph) * 12;
      const a = m.a * (0.55 + 0.45 * Math.sin(t * 1.6 + m.ph));
      if (a <= 0.02) continue;
      ctx.fillStyle = `rgba(255,214,158,${a.toFixed(3)})`;
      ctx.beginPath(); ctx.arc(x, y, m.r, 0, TAU); ctx.fill();
    }
    // 被风卷起的落叶
    for (const l of leaves) {
      const lt = t - l.delay;
      if (lt < 0) continue;
      const span = W + 500;
      const x = ((l.x0 - lt * l.sp) % span + span) % span - 140;
      const y = l.y + Math.sin(lt * 1.5 + l.ph) * 30 - lt * 3;
      if (y < 120 || y > H + 30) continue;
      const a = Math.min(1, lt * 1.5) * (1 - ramp(lt, 9.4, 10.6));
      if (a <= 0.02) continue;
      ctx.save(); ctx.translate(x, y); ctx.rotate(l.ph + lt * l.rs);
      ctx.fillStyle = l.warm ? `rgba(255,170,98,${0.72 * a})` : `rgba(30,22,40,${0.78 * a})`;
      ctx.beginPath(); ctx.ellipse(0, 0, l.size * 1.7, l.size * 0.62, 0, 0, TAU); ctx.fill();
      ctx.restore();
    }

    // 暗角
    const vg = ctx.createRadialGradient(W * 0.52, H * 0.46, 250, W * 0.5, H * 0.5, 800);
    vg.addColorStop(0, 'rgba(6,4,14,0)'); vg.addColorStop(0.72, 'rgba(6,4,14,0.22)'); vg.addColorStop(1, 'rgba(6,4,14,0.68)');
    ctx.fillStyle = vg; ctx.fillRect(0, 0, W, H);
    const top = ctx.createLinearGradient(0, 0, 0, 120);
    top.addColorStop(0, 'rgba(6,5,18,0.42)'); top.addColorStop(1, 'rgba(6,5,18,0)');
    ctx.fillStyle = top; ctx.fillRect(0, 0, W, 120);

    // 轻微胶片颗粒
    const frame = Math.floor(t * 30);
    for (let i = 0; i < 300; i++) {
      const gx = rnd(frame * 0.731 + i * 1.37) * W, gy = rnd(frame * 0.913 + i * 2.11) * H;
      const ga = 0.015 + rnd(frame + i * 3.3) * 0.035;
      ctx.fillStyle = i % 3 === 0 ? `rgba(0,0,0,${ga})` : `rgba(255,244,230,${ga})`;
      ctx.fillRect(gx, gy, 1.6, 1.6);
    }
  }

  // ---------- 录制 ----------
  const stream = canvas.captureStream(30);
  const mime = ['video/webm;codecs=vp8', 'video/webm;codecs=vp9', 'video/webm'].find((m) => window.MediaRecorder && MediaRecorder.isTypeSupported(m));
  if (!mime) throw new Error('当前浏览器不支持 MediaRecorder 的 WebM 录制');
  const rec = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: 4_200_000 });
  const chunks = [];
  rec.ondataavailable = (ev) => { if (ev.data && ev.data.size) chunks.push(ev.data); };
  const stopped = new Promise((resolve) => { rec.onstop = resolve; });
  drawScene(0);
  rec.start(250);
  const t0 = performance.now();
  let lastDraw = -1;
  await new Promise((resolve) => {
    const tick = () => {
      const elapsed = (performance.now() - t0) / 1000;
      const t = Math.min(duration, elapsed);
      if (t - lastDraw >= 1 / 30 - 0.002 || lastDraw < 0) {
        drawScene(t);
        lastDraw = t;
      }
      if (elapsed >= duration + 0.18) { resolve(); return; }
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
  rec.stop();
  await stopped;
  stream.getTracks().forEach((tr) => tr.stop());
  const blob = new Blob(chunks, { type: 'video/webm' });
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let bin = '';
  const step = 0x8000;
  for (let i = 0; i < bytes.length; i += step) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + step));
  return { base64: btoa(bin), mime, bytes: bytes.length };
}

async function main() {
  const pw = await importPlaywright();
  const exe = findChromium();
  console.log(`[demo] 浏览器：${exe || 'Playwright 默认 Chromium'}`);
  const browser = await pw.chromium.launch({
    executablePath: exe, headless: true,
    args: ['--autoplay-policy=no-user-gesture-required', '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--hide-scrollbars'],
  });
  let result;
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1 });
    page.on('console', (m) => { if (m.type() === 'error') console.error('[page error]', m.text()); });
    page.on('pageerror', (e) => console.error('[pageerror]', e.message));
    await page.setContent('<!doctype html><html><body style="margin:0;background:#000"></body></html>');
    console.log(`[demo] 正在录制 ${DURATION}s 画面（实时录制，约需 ${DURATION + 4} 秒）…`);
    const started = Date.now();
    result = await page.evaluate(recordDemo, DURATION);
    console.log(`[demo] 录制完成，用时 ${((Date.now() - started) / 1000).toFixed(1)}s，原始 ${(result.bytes / 1024).toFixed(0)} KB`);
  } finally {
    await browser.close();
  }

  fs.mkdirSync(OUT_DIR, { recursive: true });
  const rawFile = path.join(os.tmpdir(), `framelingo-demo-raw-${process.pid}.webm`);
  fs.writeFileSync(rawFile, Buffer.from(result.base64, 'base64'));
  const ffmpeg = findFfmpeg();
  let remuxed = false;
  if (ffmpeg) {
    try {
      execFileSync(ffmpeg, ['-y', '-hide_banner', '-loglevel', 'error', '-i', rawFile, '-c', 'copy', '-an', OUT_FILE], { stdio: 'inherit' });
      remuxed = true;
      console.log(`[demo] 已用 ffmpeg 重封装（写入时长信息）：${ffmpeg}`);
    } catch (err) {
      console.warn('[demo] ffmpeg 重封装失败，将直接使用原始录制文件：', err.message);
    }
  } else {
    console.warn('[demo] 未找到 ffmpeg，将直接使用原始录制文件（时长元数据可能不完整）');
  }
  if (!remuxed) fs.copyFileSync(rawFile, OUT_FILE);
  try { fs.unlinkSync(rawFile); } catch { /* ignore */ }
  const size = fs.statSync(OUT_FILE).size;
  console.log(`[demo] 输出：${OUT_FILE}（${(size / 1024).toFixed(0)} KB，${result.mime}）`);
}

main().catch((err) => {
  console.error('[demo] 生成失败：', err);
  process.exitCode = 1;
});
