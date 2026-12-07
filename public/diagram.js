// Draws a flow diagram from its text. The drawing library is served by this app and loaded on first use.
let library = null;
let count = 0;

function load() {
  library ??= new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = 'vendor/mermaid.js';
    script.onload = () => {
      window.mermaid.initialize({
        startOnLoad: false,
        securityLevel: 'strict', // no links, scripts or raw markup from the diagram text
        suppressErrorRendering: true,
        theme: matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'neutral'
      });
      resolve(window.mermaid);
    };
    script.onerror = () => { library = null; reject(new Error('drawing library missing')); };
    document.head.append(script);
  });
  return library;
}

// Resolves to SVG markup, or rejects when the text can not be drawn.
export async function drawDiagram(code) {
  const mermaid = await load();
  return (await mermaid.render(`diagram${++count}`, code)).svg;
}
