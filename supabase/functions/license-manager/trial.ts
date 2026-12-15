/** Only the Edge Function holds the PKCS#8 key. */
export async function issueTeamTrial(teamId: string, createdAt: string, privateKey?: string) {
  const startedAt = Date.parse(createdAt);
  if (!Number.isFinite(startedAt)) throw new Error("Missing company creation time");
  const receipt = JSON.stringify({ type: "team-trial-v1", teamId, startedAt, checkedAt: Date.now() });
  if (!privateKey) throw new Error("Trial signing is not configured");
  const key = await crypto.subtle.importKey(
    "pkcs8", Uint8Array.from(atob(privateKey), c => c.charCodeAt(0)),
    { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"],
  );
  const signature = await crypto.subtle.sign(
    { name: "ECDSA", hash: "SHA-256" }, key, new TextEncoder().encode(receipt),
  );
  return { receipt, signature: btoa(String.fromCharCode(...new Uint8Array(signature))) };
}
