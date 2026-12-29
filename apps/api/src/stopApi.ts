/**
 * API を止める。通信量のアラーム（infra/lib/dojo-stack.ts の ApiStopped）だけが呼ぶ。
 * 入口（execute-api のアドレス）を無効にするので、すべての窓口が一度に止まる。戻すのは人だけ（docs/GUIDE.md の「API の自動停止」）
 */
export function createHandler(disable: (apiId: string) => Promise<{ DisableExecuteApiEndpoint?: boolean }>, apiId: string) {
  return async () => {
    // 失敗は投げたままにする。Lambda があと2回やり直し、それでもだめならメールで知らせる
    const { DisableExecuteApiEndpoint: stopped } = await disable(apiId);
    if (stopped !== true) throw new Error('API を止められませんでした');
    console.warn(JSON.stringify({ event: 'api_stopped' }));
  };
}

export const handler = async () => {
  const { ApiGatewayV2Client, UpdateApiCommand } = await import('@aws-sdk/client-apigatewayv2');
  const client = new ApiGatewayV2Client({});
  return createHandler((ApiId) => client.send(new UpdateApiCommand({ ApiId, DisableExecuteApiEndpoint: true })), process.env.API_ID!)();
};
