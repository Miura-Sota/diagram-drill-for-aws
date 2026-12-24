/**
 * Lambda の実行環境に入っている SDK のうち、使う分だけの型。
 * 依存パッケージには足していないので、使える項目を増やすときは AWS の AdminCreateUser の説明を見てここに書く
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
  export class CognitoIdentityProviderClient {
    constructor(config: { maxAttempts?: number });
    send(command: AdminCreateUserCommand): Promise<unknown>;
  }
}
