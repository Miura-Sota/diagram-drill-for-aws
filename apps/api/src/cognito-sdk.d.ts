/**
 * Lambda の実行環境に入っている SDK のうち、使う分だけの型。
 * 依存パッケージには足していないので、使う操作や項目を増やすときは AWS の API の説明を見てここに書く
 */
declare module '@aws-sdk/client-cognito-identity-provider' {
  export interface AdminCreateUserInput {
    UserPoolId: string;
    Username: string;
    TemporaryPassword: string;
    DesiredDeliveryMediums: ['EMAIL'];
    UserAttributes?: { Name: string; Value: string }[];
    MessageAction?: 'RESEND';
  }
  export class AdminCreateUserCommand {
    constructor(input: AdminCreateUserInput);
  }
  /** 次の2つは、アクセストークンの本人だけを相手にする。IAM の権限は要らない（あっても使われない） */
  export class GetUserCommand {
    constructor(input: { AccessToken: string });
  }
  export class DeleteUserCommand {
    constructor(input: { AccessToken: string });
  }
  export class CognitoIdentityProviderClient {
    constructor(config: { maxAttempts?: number });
    send(command: AdminCreateUserCommand | GetUserCommand | DeleteUserCommand): Promise<unknown>;
  }
}
