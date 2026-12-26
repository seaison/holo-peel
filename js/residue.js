/**
 * Underlay canvas for subtle adhesive residue streaks and rub-to-roll glue crumbs.
 */
export class ResidueLayer {
  constructor(residueCanvas, crumbsCanvas) {
    this.resCanvas = residueCanvas;
    this.resCtx = residueCanvas.getContext('2d');
    this.crumbCanvas = crumbsCanvas;
    this.crumbCtx = crumbsCanvas.getContext('2d');

    this.dpr = 1;
    this.width = 1;
    this.height = 1;
    this.crumbs = [];
    this.hasResidue = false;
    this.resize();
  }

  resize() {
    this.dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.width = window.innerWidth;
    this.height = window.innerHeight;

    // Preserve residue canvas across minor resizes by snapshotting
    let prev = null;
    if (this.hasResidue && this.resCanvas.width > 0 && this.resCanvas.height > 0) {
      prev = document.createElement('canvas');
      prev.width = this.resCanvas.width;
      prev.height = this.resCanvas.height;
      prev.getContext('2d').drawImage(this.resCanvas, 0, 0);
    }

    for (const c of [this.resCanvas, this.crumbCanvas]) {
      c.width = Math.max(1, Math.round(this.width * this.dpr));
      c.height = Math.max(1, Math.round(this.height * this.dpr));
    }
    this.resCtx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    this.crumbCtx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);

    if (prev) {
      this.resCtx.drawImage(prev, 0, 0, this.width, this.height);
    }
  }

  /**
   * Deposits subtle adhesive film & paper/glue micro-fibres at a world coordinate
   * (centered coords: 0,0 = screen center).
   */
  stamp(worldX, worldY, radius, tack, isDark) {
    const cx = this.width * 0.5 + worldX;
    const cy = this.height * 0.5 + worldY;
    const ctx = this.resCtx;
    this.hasResidue = true;

    ctx.save();
    const alpha = Math.min(0.14, 0.025 + tack * 0.08);
    const col = isDark ? `rgba(210, 214, 224, ${alpha})` : `rgba(115, 120, 134, ${alpha * 1.15})`;
    const grad = ctx.createRadialGradient(cx, cy, 1, cx, cy, radius);
    grad.addColorStop(0, col);
    grad.addColorStop(0.65, isDark ? `rgba(200, 205, 218, ${alpha * 0.45})` : `rgba(120, 125, 140, ${alpha * 0.5})`);
    grad.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.arc(cx, cy, radius, 0, Math.PI * 2);
    ctx.fill();

    // Subtle tiny glue fibres
    const count = 2 + Math.floor(tack * 4);
    ctx.strokeStyle = isDark ? 'rgba(230,234,242,0.12)' : 'rgba(90,94,106,0.14)';
    ctx.lineWidth = 0.8;
    for (let i = 0; i < count; i++) {
      const a = Math.random() * Math.PI * 2;
      const r = Math.random() * radius * 0.72;
      const sx = cx + Math.cos(a) * r;
      const sy = cy + Math.sin(a) * r;
      const len = 3 + Math.random() * 8;
      const dir = Math.random() * Math.PI * 2;
      ctx.beginPath();
      ctx.moveTo(sx, sy);
      ctx.quadraticCurveTo(
        sx + Math.cos(dir + 0.4) * len * 0.5,
        sy + Math.sin(dir + 0.4) * len * 0.5,
        sx + Math.cos(dir) * len,
        sy + Math.sin(dir) * len
      );
      ctx.stroke();
    }
    ctx.restore();
  }

  /**
   * Rubbing empty background softly erases residue and rolls up tiny adhesive crumbs.
   */
  rub(clientX, clientY, vx, vy, isDark) {
    if (!this.hasResidue) return;
    const ctx = this.resCtx;
    const brushR = 16;

    // Sample pixel alpha to see if there's residue here
    const sx = Math.max(0, Math.min(this.resCanvas.width - 1, Math.round(clientX * this.dpr)));
    const sy = Math.max(0, Math.min(this.resCanvas.height - 1, Math.round(clientY * this.dpr)));
    const sample = ctx.getImageData(sx, sy, 1, 1).data[3];

    ctx.save();
    ctx.globalCompositeOperation = 'destination-out';
    const g = ctx.createRadialGradient(clientX, clientY, 1, clientX, clientY, brushR);
    g.addColorStop(0, 'rgba(0,0,0,0.42)');
    g.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(clientX, clientY, brushR, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();

    if (sample > 8 && this.crumbs.length < 90 && Math.random() < 0.45) {
      this.crumbs.push({
        x: clientX + (Math.random() - 0.5) * 10,
        y: clientY + (Math.random() - 0.5) * 10,
        vx: vx * 0.16 + (Math.random() - 0.5) * 28,
        vy: vy * 0.16 + (Math.random() - 0.5) * 28,
        r: 1.2 + Math.random() * 1.8,
        life: 6 + Math.random() * 6,
        maxLife: 12,
        dark: isDark,
      });
    }
  }

  step(dt) {
    const ctx = this.crumbCtx;
    ctx.clearRect(0, 0, this.width, this.height);
    if (this.crumbs.length === 0) return;

    const drag = Math.exp(-dt * 7.5);
    for (let i = this.crumbs.length - 1; i >= 0; i--) {
      const c = this.crumbs[i];
      c.x += c.vx * dt;
      c.y += c.vy * dt;
      c.vx *= drag;
      c.vy *= drag;
      c.life -= dt;
      if (c.life <= 0) {
        this.crumbs.splice(i, 1);
        continue;
      }
      const a = Math.min(1, c.life / 1.5) * 0.48;
      ctx.fillStyle = c.dark ? `rgba(218, 222, 232, ${a})` : `rgba(128, 132, 146, ${a})`;
      ctx.beginPath();
      ctx.ellipse(c.x, c.y, c.r * 1.35, c.r * 0.85, Math.atan2(c.vy, c.vx), 0, Math.PI * 2);
      ctx.fill();
    }
  }

  clear() {
    this.resCtx.clearRect(0, 0, this.width, this.height);
    this.crumbCtx.clearRect(0, 0, this.width, this.height);
    this.crumbs.length = 0;
    this.hasResidue = false;
  }
}
