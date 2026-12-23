/** Binary files the Worker imports (fonts for certificates). */
declare module "*.bin" {
	const data: ArrayBuffer;
	export default data;
}

/** WebAssembly the Worker imports, already compiled. */
declare module "*.wasm" {
	const module: WebAssembly.Module;
	export default module;
}
