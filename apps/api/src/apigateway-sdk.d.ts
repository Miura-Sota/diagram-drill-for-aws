/**
 * Lambda の実行環境に入っている SDK のうち、使う分だけの型（cognito-sdk.d.ts と同じく、依存パッケージには足していない）
 */
declare module '@aws-sdk/client-apigatewayv2' {
  export class UpdateApiCommand {
    constructor(input: { ApiId: string; DisableExecuteApiEndpoint: boolean });
  }
  export class ApiGatewayV2Client {
    constructor(config: object);
    send(command: UpdateApiCommand): Promise<{ DisableExecuteApiEndpoint?: boolean }>;
  }
}
