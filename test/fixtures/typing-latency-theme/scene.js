// Typing-latency fixture scene: a faint horizon arc, plus one expanding ring per
// real work pulse, so the scene worker stays busy the way a live theme does.
const rings = [];

defineScene({
  pulse(event, env) {
    if (!env || env.reduced) return;
    rings.push({born: env.time || 0, error: event.status === 'error'});
    if (rings.length > 12) rings.shift();
  },
  draw(ctx, env) {
    const w = env.width || 1;
    const h = env.height || 1;
    const now = env.time || 0;
    ctx.clearRect(0, 0, w, h);
    if (!env.full) return;
    ctx.lineWidth = 1;
    ctx.strokeStyle = env.colors.accent;
    ctx.globalAlpha = 0.18;
    ctx.beginPath();
    ctx.arc(w / 2, h * 1.6, h * 1.25, Math.PI * 1.2, Math.PI * 1.8);
    ctx.stroke();
    for (const ring of rings) {
      const age = now - ring.born;
      if (age > 2.4) continue;
      ctx.globalAlpha = 0.4 * (1 - age / 2.4);
      ctx.strokeStyle = ring.error ? env.colors.danger : env.colors.leaf;
      ctx.beginPath();
      ctx.arc(w / 2, h * 0.4, 20 + age * 160, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.globalAlpha = 1;
  }
});
