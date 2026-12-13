declare module '*.wasm?init' {
  const mod: WebAssembly.Module;
  export default mod;
}

declare module '*.wasm?url' {
  const url: string;
  export default url;
}

declare module '*.data?url' {
  const url: string;
  export default url;
}
