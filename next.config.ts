import type {NextConfig} from 'next';

const nextConfig: NextConfig = {
  reactStrictMode: true,
  eslint: {
    ignoreDuringBuilds: true,
  },
  typescript: {
    ignoreBuildErrors: false,
  },
  // Allow access to remote image placeholder.
  images: {
    remotePatterns: [
      {
        protocol: 'https',
        hostname: 'picsum.photos',
        port: '',
        pathname: '/**', // This allows any path under the hostname
      },
    ],
  },
  output: 'standalone',
  // The IEEE manufacturer database is loaded on demand by the discovery endpoint;
  // make sure the bundler ships it with that function.
  serverExternalPackages: ['oui-data'],
  outputFileTracingIncludes: {
    '/api/agent/v1/report/discovery': ['./node_modules/oui-data/**/*'],
  },
  transpilePackages: ['motion'],
  experimental: {
    webpackMemoryOptimizations: true,
    cpus: 1,
  },
  webpack: (config, {dev}) => {
    // HMR is disabled in AI Studio via DISABLE_HMR env var.
    // Do not modify—file watching is disabled to prevent flickering during agent edits.
    if (dev && process.env.DISABLE_HMR === 'true') {
      config.watchOptions = {
        ignored: /.*/,
      };
    }
    return config;
  },
};

export default nextConfig;
