/**
 * Swagger UI for the app's API (spec: /docs-json). Same options as the
 * NestJS docs the team already uses: authorization kept across reloads,
 * tags in the app's menu order, operations sorted A→Z, deep links to each operation.
 */

const UI = 'https://unpkg.com/swagger-ui-dist@5.17.14';

const HTML = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Creative-tool API docs</title>
  <link rel="stylesheet" href="${UI}/swagger-ui.css">
  <link rel="icon" type="image/png" href="${UI}/favicon-32x32.png" sizes="32x32">
  <style>
    html { box-sizing: border-box; overflow-y: scroll; }
    *, *:before, *:after { box-sizing: inherit; }
    body { margin: 0; background: #fafafa; }
  </style>
</head>
<body>
  <div id="swagger-ui"></div>
  <script src="${UI}/swagger-ui-bundle.js" crossorigin></script>
  <script src="${UI}/swagger-ui-standalone-preset.js" crossorigin></script>
  <script>
    window.onload = function () {
      window.ui = SwaggerUIBundle({
        url: '/docs-json',
        dom_id: '#swagger-ui',
        deepLinking: true,
        presets: [SwaggerUIBundle.presets.apis, SwaggerUIStandalonePreset],
        plugins: [SwaggerUIBundle.plugins.DownloadUrl],
        layout: 'StandaloneLayout',
        persistAuthorization: true,
        operationsSorter: 'alpha',
        withCredentials: true,
      });
    };
  </script>
</body>
</html>`;

export function GET() {
  return new Response(HTML, { headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' } });
}
