// Runs beside a measurement, outside the app: the same 1 ms of work every
// 15 ms. When that takes far longer, the Mac held programs up, and a pause
// measured in the app at that moment says nothing about the app.
const work = () => { const t = performance.now(); let x = 0; for (let i = 0; i < 1e6; i++) x += i % 7; return x && performance.now() - t; };
for (let i = 0; i < 50; i++) work();
const took = [];
setInterval(() => took.push(work()), 15);
process.on("SIGTERM", () => {
  took.sort((a, b) => a - b);
  process.stdout.write(JSON.stringify({ usual: +took[took.length >> 1].toFixed(1), slow: +took[Math.floor(took.length * 0.99)].toFixed(1), worst: Math.round(took.at(-1)) }), () => process.exit(0));
});
process.stdout.write("ready\n");
