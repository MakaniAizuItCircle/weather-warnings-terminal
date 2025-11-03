// 目的: extra.xmlから沖縄の警報XMLを見つけ、XMLから「うるま市」の警報/注意報を文字列で返す。
import type {WeatherWarningsXMLExtra, WeatherWarningsXMLEntry, WarningsArrays} from "./types";
import {XMLParser} from "fast-xml-parser"
import {HttpError, ConfigurationError} from "./errors"
import { promises as fs } from "fs"

// fast-xml-parser 設定（属性を保持、接頭辞は@_）
const PARSER_OPTIONS = {
    ignoreAttributes: false,
    attributeNamePrefix: "@_"
}

// UTC(ISO) → JSTの日付文字列(YYYY年MM月DD日HH時MM分)に変換。
const convertUTCToJSTTime = (dateString: string): string => {
    const date = new Date(dateString)
    date.setTime(date.getTime() + 9 * 60 * 60 * 1000)
    return date.toISOString().replace(
        /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}).+Z$/ui,
        '$1年$2月$3日$4時$5分'
    )
};

// 単体/配列のどちらでも配列として扱うためのラッパー。
function ensureArray(value: any) {
    return Array.isArray(value)
        ? value
        : [value]
}

// HTTPクライアントのインターフェース（テスト差し替え用）
interface HttpFetcher {
    fetch(url: string): Promise<Response>;
}

// デフォルトのHTTPクライアント（非2xxならHttpError）。
class DefaultHttpFetcher implements HttpFetcher {
    async fetch(url: string): Promise<Response> {
        const response = await fetch(url);
        if (response.ok) {
            return response;
        } else {
            throw new HttpError(response);
        }
    }
}

// extra.xmlから沖縄気象台の警報エントリ(URL/updated)を取得する。
export class WeatherExtraFetcher {
    private static readonly EXTRA_URL = 'https://www.data.jma.go.jp/developer/xml/feed/extra.xml'
    private static readonly ENTRY_AUTHOR_OKINAWA = '沖縄気象台'
    private static readonly ENTRY_TITLE = '気象警報・注意報（Ｈ２７）'

    private readonly httpFetcher: HttpFetcher

    // HTTPクライアントを受け取る（テスト差し替え可）
    constructor(fetcher: HttpFetcher) {
        this.httpFetcher = fetcher
    }

    // extra.xmlから対象エントリを探し、URLと更新日時を返す（無ければnull）。
    public async getOkinawaExtra(): Promise<WeatherWarningsXMLExtra | null> {
        let response: Response
        try {
            response = await this.httpFetcher.fetch(WeatherExtraFetcher.EXTRA_URL)
            let xmlData = ''
            xmlData = await response.text()
            const parser: XMLParser = new XMLParser(PARSER_OPTIONS)
            const data = parser.parse(xmlData)
            const entries = data.feed?.entry ? ensureArray(data.feed.entry) : []
            const okinawaEntry = entries.find(
                (entry: WeatherWarningsXMLEntry) =>
                    entry.title === WeatherExtraFetcher.ENTRY_TITLE &&
                    entry.author?.name === WeatherExtraFetcher.ENTRY_AUTHOR_OKINAWA
            )
            return okinawaEntry ? {
                url: okinawaEntry.link["@_href"],
                updated: okinawaEntry.updated
            } : null
        } catch (error) {
            console.error('沖縄の気象情報(extra)の取得またはパース中にエラーが発生しました。', error)
            throw error
        }
    }
}

// うるま市の警報/注意報だけを抽出するフェッチャー。
export class UrumaWeatherWarningFetcher {
    // 抽出対象の市町村名
    private static readonly ITEM_AREA_NAME = 'うるま市'
    // 対象のWarning種別
    private static readonly WARNING_TYPE = '気象警報・注意報（市町村等）'

    private readonly httpFetcher: HttpFetcher
    private readonly urumaWeatherWarningUrl: string
    private readonly urumaWeatherWarningUpdated: string

    // fetcher/url/updated を受け取る。どれか欠けていればエラー。
    constructor(fetcher: HttpFetcher, url: string, updated: string) {
        if (!fetcher || !url || !updated) {
            throw ConfigurationError.forInvalidConstructorArguments('UrumaWeatherWarningFetcher.constructor')
        }
        this.urumaWeatherWarningUrl = url
        this.urumaWeatherWarningUpdated = updated
        this.httpFetcher = fetcher
    }

    // うるま市の警報XMLを取得し、生のXML文字列を返す。
    private async fetchOkinawaWarningsXml(): Promise<string> {
        try {
            const response = await this.httpFetcher.fetch(this.urumaWeatherWarningUrl)
            return await response.text()
        } catch (error) {
            console.error('沖縄島内各地の注意報・警報取得に失敗', error)
            throw error
        }
    }

    // Kindを走査し「特別警報/警報/注意報」に分類（解除/なしは除外）。
    private classifyWarnings(kinds: any[], separatedWarningsArrays: WarningsArrays): void {
        kinds.forEach(
            (kind: any) => {
                if (!['解除', '発表警報・注意報はなし'].includes(kind.Status)) {
                    if (kind.Name) {
                        if (kind.Name.includes('特別警報')) {
                            separatedWarningsArrays.special_warnings.push(kind.Name)
                        } else if (kind.Name.includes('警報')) {
                            separatedWarningsArrays.warnings.push(kind.Name)
                        } else if (kind.Name.includes('注意報')) {
                            separatedWarningsArrays.advisories.push(kind.Name)
                        }
                    }
                }
            }
        )
    }

    // XML文字列をオブジェクトにパースする。
    private parseOkinawaWarningsXML(xmlData: string): any {
        try {
            const parser = new XMLParser(PARSER_OPTIONS)
            return parser.parse(xmlData)
        } catch (error) {
            console.error('沖縄島の警報・注意報XMLのパース中にエラー', error)
            throw error
        }
    }

    // パース結果から「うるま市」の特別警報/警報/注意報だけを取り出す（XMLが不正ならエラー）。
    private extractUrumaWarningsFromParsedData(parsedData: any): WarningsArrays {
        const urumaWarnings: WarningsArrays = {
            special_warnings: [],
            warnings: [],
            advisories: []
        }
        if (!parsedData.Report?.Body?.Warning) {
            throw ConfigurationError.forInvalidXml()
        }
        // Warning(type="気象警報・注意報（市町村等）") を探す（必須要素）。
        const warnings = ensureArray(parsedData.Report.Body.Warning)
        const targetWarning = warnings.find(
            (warning: any): boolean => {
                return warning['@_type'] === UrumaWeatherWarningFetcher.WARNING_TYPE
            }
        )
        if (targetWarning) {
            // うるま市のItemを探す（無ければスキップ）。
            const warningItems = ensureArray(targetWarning.Item)
            const foundItem = warningItems.find(
                (item: any) => item?.Area?.Name === UrumaWeatherWarningFetcher.ITEM_AREA_NAME
            )
            if (foundItem?.Kind) {
                this.classifyWarnings(ensureArray(foundItem.Kind), urumaWarnings)
            }
        } else {
            throw ConfigurationError.forInvalidXml()
        }
        //XMLの構造が正しく、うるま市に警報・注意報が発令していなければ、空のWarningsArraysを返す仕組み。
        return urumaWarnings
    }

    // 特別警報→警報→注意報の順で並べ、カンマ区切りの文字列にする（無ければ「警報・注意報なし」）。
    private formatWarningsAsString(warnings: WarningsArrays): string {
        const allWarnings = [
            ...warnings.special_warnings.sort(),
            ...warnings.warnings.sort(),
            ...warnings.advisories.sort()
        ]
        if (allWarnings.length > 0) {
            return allWarnings.join(',')
        } else {
            return '警報・注意報なし'
        }
    }


    // 入口: 取得→パース→うるま市の抽出→文字列化（XMLが不正ならエラー）。
    public async parseUrumaWarningsXmlToString(): Promise<string> {
        try {
            const parsedData = this.parseOkinawaWarningsXML(await this.fetchOkinawaWarningsXml())
            const separatedWarningsArrays = this.extractUrumaWarningsFromParsedData(parsedData)
            return this.formatWarningsAsString(separatedWarningsArrays)
        } catch (error) {
            if (error instanceof ConfigurationError) {
                console.error('XMLデータに異常がありうるま市の警報・注意報を抽出できませんでした。')
            }
            throw error
        }
    }
}

// ここからは、実行時に気象庁のXMLを実際に取得してターミナルに出力する処理。
// ライブラリとしてインポートされた場合に実行されないよう、エントリポイント判定を行う。
if (typeof require !== 'undefined' && require.main === module) {
    const FIVE_MIN = 5 * 60 * 1000;
    const http = new DefaultHttpFetcher()
    let isRunning = false

    const runOnce = async () => {
        if (isRunning) {
            console.log('前回の取得処理がまだ実行中のため、今回の実行をスキップします。')
            return
        }
        isRunning = true
        try {
            console.log(`[${new Date().toLocaleString('ja-JP')}] 気象庁から最新の警報・注意報を取得しています...`)

            const extraFetcher = new WeatherExtraFetcher(http)
            const extra = await extraFetcher.getOkinawaExtra()

            if (!extra) {
                // extra.xmlに沖縄の対象エントリが見つからないケースがある。
                // その場合は updated.txt を参照し、1時間以内の更新時刻が残っていれば注意報は継続中と判定する。
                const withinOneHour = (iso: string): boolean => {
                    const t = new Date(iso)
                    if (isNaN(t.getTime())) return false
                    const now = Date.now()
                    const diff = now - t.getTime()
                    return diff >= 0 && diff <= 60 * 60 * 1000
                }
                let prevUpdated = ''
                try {
                    prevUpdated = (await fs.readFile('updated.txt', 'utf-8')).trim()
                } catch {
                    // ファイルが無い/読めない場合は空として扱う
                    prevUpdated = ''
                }
                if (prevUpdated && withinOneHour(prevUpdated)) {
                    const updatedJst = convertUTCToJSTTime(prevUpdated)
                    console.log(`[${updatedJst}] うるま市: 注意報等継続中（extra.xml欠落のため継続判定）`)
                    // 継続中と判断するため、updated.txt は変更しない
                } else {
                    await fs.writeFile('updated.txt', '')
                    console.log('対象エントリが見つからず、updated.txtが空または1時間以上前のため、注意報はないと判断しました。')
                }
                return
            }

            const updatedJst = convertUTCToJSTTime(extra.updated)
            const warningFetcher = new UrumaWeatherWarningFetcher(http, extra.url, extra.updated)
            const warningsText = await warningFetcher.parseUrumaWarningsXmlToString()

            // updated.txt に発表・更新時刻を保存（警報・注意報なし/解除なら空ファイル）
            if (warningsText === '警報・注意報なし') {
                await fs.writeFile('updated.txt', '')
            } else {
                await fs.writeFile('updated.txt', extra.updated)
            }

            console.log(`[${updatedJst}発表] うるま市: ${warningsText}`)
        } catch (e: any) {
            if (e instanceof HttpError) {
                console.error('HTTPエラーが発生しました:', e.message)
            } else if (e instanceof ConfigurationError) {
                console.error('設定/XMLの問題により処理できませんでした:', e.message)
            } else {
                console.error('不明なエラーが発生しました:', e?.message ?? e)
            }
            // スケジューラは継続させる（終了しない）
        } finally {
            isRunning = false
        }
    }

    // 初回即時実行
    runOnce()
    // 5分ごとに実行
    const timer = setInterval(runOnce, FIVE_MIN)

    const cleanUp = () => {
        clearInterval(timer)
        console.log('スケジューラを停止しました。')
        if (typeof process !== 'undefined' && process.exit) {
            process.exit(0)
        }
    }

    if (typeof process !== 'undefined' && process.on) {
        process.on('SIGINT', cleanUp)
        process.on('SIGTERM', cleanUp)
    }
}
