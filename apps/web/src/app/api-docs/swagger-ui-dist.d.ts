// Paket `swagger-ui-dist` tidak membawa tipe; hanya permukaan yang dipakai `swagger-view.tsx`.
declare module "swagger-ui-dist/swagger-ui-bundle.js" {
  const SwaggerUIBundle: (config: {
    domNode: HTMLElement;
    spec: object;
    persistAuthorization?: boolean;
    tryItOutEnabled?: boolean;
    requestInterceptor?: (req: {
      url: string;
      headers: Record<string, string>;
    }) => { url: string; headers: Record<string, string> };
  }) => unknown;
  export default SwaggerUIBundle;
}
