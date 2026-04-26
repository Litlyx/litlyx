import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    globals: true,
    environment: 'node',
    include: [
      '**/tests/**/*.{test,spec}.{js,mjs,cjs,ts,mts,cts,jsx,tsx}',
      '**/*.{test,spec}.{js,mjs,cjs,ts,mts,cts,jsx,tsx}'
    ],
    exclude: [
      '**/node_modules/**',
      '**/dist/**',
      '**/.nuxt/**',
      '**/.output/**'
    ],
    testTimeout: 10000,
    coverage: {
      provider: 'v8',
      reporter: ['text', 'json', 'html'],
      include: [
        'shared_global/services/**',
        'dashboard/server/services/**'
      ],
      exclude: [
        '**/node_modules/**',
        '**/dist/**',
        '**/tests/**'
      ]
    }
  },
  resolve: {
    alias: {
      '@shared': '/shared_global',
      '@dashboard/server': '/dashboard/server'
    }
  }
});
