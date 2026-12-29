// Makes the key pair that signs releases. A maintainer runs it once, on their own computer:
//
//   node scripts/release/new-key.mjs ~/openacademy-release-key.pem
//
// The private key goes to that file and is never shown. The public key is added to
// server/release-keys.json, which every academy has built in.
import { generateKeyPairSync } from "node:crypto";
import { existsSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { publicKeyText } from "./sign.mjs";

const root = fileURLToPath(new URL("../..", import.meta.url));

export function newKey(file, keysFile = join(root, "server/release-keys.json"), repo = root) {
	const path = resolve(file);
	const inside = relative(realpathSync(repo), join(realpathSync(dirname(path)), "x"));
	if (!inside.startsWith("..")) throw new Error("Keep the private key outside the repo.");
	if (existsSync(path)) throw new Error(`${path} already exists.`);
	const { privateKey } = generateKeyPairSync("ed25519");
	writeFileSync(path, privateKey.export({ type: "pkcs8", format: "pem" }), {
		mode: 0o600,
		flag: "wx",
	});
	const keys = JSON.parse(readFileSync(keysFile, "utf8"));
	keys.push(publicKeyText(privateKey));
	writeFileSync(keysFile, `${JSON.stringify(keys, null, "\t")}\n`);
	return path;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === realpathSync(process.argv[1])) {
	if (!process.argv[2]) {
		console.error("Say where to put the private key: node scripts/release/new-key.mjs FILE");
		process.exit(1);
	}
	const path = newKey(process.argv[2]);
	console.log(`The private key is in ${path}. Next:

1. Add it to GitHub:
   gh secret set RELEASE_SIGNING_KEY --env release -R YourGPT/OpenAcademy < "${path}"
2. Keep a copy in your password manager, then delete the file. Without the key, every academy
   needs one more update through GitHub.
3. Commit server/release-keys.json. It holds only the public key.`);
}
