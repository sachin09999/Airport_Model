/** @type {import('next').NextConfig} */
const nextConfig = {
  output: 'standalone',
  async redirects() {
    return [
      {
        source: '/',
        destination: '/airport_dubai',
        permanent: false,
      },
    ];
  },
};

export default nextConfig;

