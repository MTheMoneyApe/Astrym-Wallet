import type { Plugin } from 'vite';

const LAB_BLOCK = /<!-- spp-lab:start -->[\s\S]*?<!-- spp-lab:end -->\s*/;

/** Remove the diagnostic lab from production HTML. Dev and tests keep the source. */
export function stripSppLabHtml(html: string): string {
  return html.replace(LAB_BLOCK, '');
}

export function stripSppLabPlugin(): Plugin {
  return {
    name: 'strip-spp-lab',
    apply: 'build',
    transformIndexHtml(html) {
      return stripSppLabHtml(html);
    },
  };
}
