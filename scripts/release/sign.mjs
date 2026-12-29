// Signs release/manifest.json with the private key in RELEASE_SIGNING_KEY, and checks the result
// against the public keys that academies have built in (server/release-keys.json). Uses only Node, so
// no package can read the key.
import { createPrivateKey, createPublicKey, sign, verify } from "node:crypto";
import { readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../..", import.meta.url));

/** An Ed25519 public key as its 32 bytes in Base64, the way release-keys.json lists it. */
export const publicKeyText = (key) =>
	Buffer.from(createPublicKey(key).export({ format: "jwk" }).x, "base64url").toString("base64");

/** @returns {string} the signature in Base64 */
export function signManifest(manifest, privateKeyPem, trusted) {
	const key = createPrivateKey(privateKeyPem);
	if (key.asymmetricKeyType !== "ed25519")
		throw new Error("The signing key isn't an Ed25519 key.");
	if (!trusted.includes(publicKeyText(key)))
		throw new Error(
			"Academies don't know this key: its public key isn't in server/release-keys.json.",
		);
	const signature = sign(null, manifest, key);
	if (!verify(null, manifest, createPublicKey(key), signature))
		throw new Error("The signature doesn't match.");
	return signature.toString("base64");
}

function main() {
	const key = process.env.RELEASE_SIGNING_KEY;
	if (!key) throw new Error("RELEASE_SIGNING_KEY isn't set.");
	const dir = join(root, "release");
	const trusted = JSON.parse(readFileSync(join(root, "server/release-keys.json"), "utf8"));
	const signature = signManifest(readFileSync(join(dir, "manifest.json")), key, trusted);
	writeFileSync(join(dir, "manifest.json.sig"), signature);
	console.log("Signed release/manifest.json.");
}

if (process.argv[1] && fileURLToPath(import.meta.url) === realpathSync(process.argv[1])) main();
