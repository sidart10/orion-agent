const encodedInput = process.argv[2];
const crashStage = process.argv[3] || null;

if (!encodedInput) {
  process.stderr.write("missing encoded lineage input\n");
  process.exit(2);
}

const input = JSON.parse(Buffer.from(encodedInput, "base64url").toString("utf8"));
const { preparePiLineage } = await import(
  "../../../../../src-tauri/sidecar/sessions/pi-lineage-bridge.mjs"
);

try {
  const result = await preparePiLineage(input, {
    onStage(stage) {
      if (stage !== crashStage) return;
      process.exit(86);
    },
  });
  process.stdout.write(`${JSON.stringify({ ok: true, result })}\n`);
} catch (error) {
  process.stdout.write(
    `${JSON.stringify({
      ok: false,
      error: { code: error?.code ?? null, message: error?.message ?? String(error) },
    })}\n`,
  );
  process.exitCode = 1;
}
