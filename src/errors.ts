export class HttpError extends Error {
    public response: Response;

    constructor(response: Response) {
        super(`HTTPエラー: ${response.status} ${response.statusText}`)
        this.name = 'HttpError'
        this.response = response
    }
}

export class ConfigurationError extends Error {
    private constructor(message: string) {
        super(message);
        this.name = 'ConfigurationError'
    }

    public static forMissingEnvironmentVariables(): ConfigurationError {
        return new ConfigurationError('環境変数をシステムから読み込めません。')
    }

    public static forInvalidConstructorArguments(name: string): ConfigurationError {
        return new ConfigurationError(`${name}に渡された引数が正しくありません。`)
    }

    public static forInvalidXml(){
        return new ConfigurationError('XMLに構造的欠陥があり、警報・注意報情報を取り出すことができませんでした。')
    }
}
