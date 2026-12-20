#!/usr/bin/env node
import { createReadStream, existsSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import path from 'node:path';

const rootArg = process.argv[2] ?? 'out';
const portArg = process.argv[3] ?? process.env.PORT ?? '3000';
const host = process.env.HOST ?? '127.0.0.1';

const root = path.resolve(process.cwd(), rootArg);
const port = Number.parseInt(portArg, 10);

if (!Number.isFinite(port) || port <= 0) {
  console.error(`[serve-static-export] Invalid port: ${portArg}`);
  process.exit(1);
}

if (!existsSync(root) || !statSync(root).isDirectory()) {
  console.error(`[serve-static-export] Static export directory not found: ${root}`);
  process.exit(1);
}

const mimeTypes = new Map([
  ['.css', 'text/css; charset=utf-8'],
  ['.gif', 'image/gif'],
  ['.html', 'text/html; charset=utf-8'],
  ['.ico', 'image/x-icon'],
  ['.jpeg', 'image/jpeg'],
  ['.jpg', 'image/jpeg'],
  ['.js', 'text/javascript; charset=utf-8'],
  ['.json', 'application/json; charset=utf-8'],
  ['.mjs', 'text/javascript; charset=utf-8'],
  ['.png', 'image/png'],
  ['.svg', 'image/svg+xml'],
  ['.txt', 'text/plain; charset=utf-8'],
  ['.webmanifest', 'application/manifest+json; charset=utf-8'],
  ['.webp', 'image/webp'],
  ['.woff', 'font/woff'],
  ['.woff2', 'font/woff2'],
]);

function resolveRequestPath(requestUrl = '/') {
  const url = new URL(requestUrl, `http://${host}:${port}`);
  const decodedPath = decodeURIComponent(url.pathname);
  const normalizedPath = path.normalize(decodedPath).replace(/^(\.\.[/\\])+/, '');
  const relativePath = normalizedPath === '/' ? 'index.html' : normalizedPath.slice(1);
  const candidate = path.resolve(root, relativePath);

  if (!candidate.startsWith(`${root}${path.sep}`) && candidate !== root) {
    return null;
  }

  if (existsSync(candidate) && statSync(candidate).isFile()) {
    return candidate;
  }

  if (existsSync(candidate) && statSync(candidate).isDirectory()) {
    const indexPath = path.join(candidate, 'index.html');
    if (existsSync(indexPath) && statSync(indexPath).isFile()) {
      return indexPath;
    }
  }

  const htmlPath = `${candidate}.html`;
  if (existsSync(htmlPath) && statSync(htmlPath).isFile()) {
    return htmlPath;
  }

  const notFoundPath = path.join(root, '404.html');
  return existsSync(notFoundPath) ? notFoundPath : null;
}

const server = createServer((request, response) => {
  const filePath = resolveRequestPath(request.url);

  if (!filePath) {
    response.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    response.end('Not found');
    return;
  }

  const extension = path.extname(filePath);
  const contentType = mimeTypes.get(extension) ?? 'application/octet-stream';
  response.writeHead(filePath.endsWith('404.html') ? 404 : 200, {
    'Cache-Control': 'no-store',
    'Content-Type': contentType,
  });
  createReadStream(filePath).pipe(response);
});

server.listen(port, host, () => {
  console.log(`[serve-static-export] Serving ${root} at http://${host}:${port}`);
});

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    server.close(() => process.exit(0));
  });
}
