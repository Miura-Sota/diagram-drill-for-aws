/**
 * Lambda の実行環境に入っている SDK のうち、使う分だけの型（cognito-sdk.d.ts と同じく、依存パッケージには足していない）
 */
declare module '@aws-sdk/client-sns' {
  export class PublishCommand {
    constructor(input: { TopicArn: string; Subject: string; Message: string });
  }
  export class SNSClient {
    constructor(config: object);
    send(command: PublishCommand): Promise<unknown>;
  }
}
