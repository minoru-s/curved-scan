# CurveScan

CurveScanは、プリント写真・文書・本のページをブラウザ内だけで平面化するスキャンPWAです。四隅だけの台形補正に加えて、紙面の輪郭と5×5の曲面格子を手動編集できます。入力画像、編集途中の画像、補正結果は外部へ送信しません。

## プロトタイプでできること

- JPG / PNGを1枚読み込み（24MPを超える画像は縦横比を保って自動縮小）
- 四隅、外周、5×5格子の手動修正とUndo / Redo
- UVDoc由来のローカルONNXモデルによる曲面補正候補
- 写真・文書・本向けの非生成型の色調整
- 台形補正のみ／曲面補正後の比較
- 自動、A/B判、3:2、4:3、1:1、自由比率の出力
- 紙面端ぴったりのJPG / PNG / 単一ページ画像PDF保存
- Chrome / Safari向けPWA、GitHub Pagesのプロジェクトサイト対応

現プロトタイプは1ページ・1画像です。見開きの左右分割／非分割、複数画像キュー、複数ページPDFは次段階の範囲です。

## ローカル起動

Node.js 22を推奨します。

```sh
npm install
npm run dev
```

テストと公開用ビルド:

```sh
npm test
npm run build
npm run preview
```

`vite.config.ts`の`base: "./"`により、`https://<user>.github.io/<repository>/`のようなサブパスでも資産を解決できます。

## GitHub Pages

`.github/workflows/deploy-pages.yml`を同梱しています。現時点では手動実行専用で、通常のpushでは公開しません。公開するときはGitHubのRepository settingsでPagesのSourceを「GitHub Actions」に設定し、Actions画面からワークフローを実行します。

## PWAとオフライン動作

初回オンライン表示時にアプリ本体をキャッシュします。約30MBの曲面補正モデルとONNX RuntimeのWASMは、最初に「曲面を自動補正」を使ったときに同一originから読み込み、次回利用に備えてキャッシュします。ブラウザのストレージ消去後は再取得が必要です。

Chromeでは条件を満たすとヘッダーに「アプリとして追加」が表示されます。Safariでは共有メニュー／ファイルメニューの「Dockに追加」を利用できます。選択した画像と補正結果はService Workerのキャッシュ対象外です。

## 構成

- `src/core/geometry.ts`: 台形と曲面格子の逆写像
- `src/core/warp.ts`: 高解像度のタイル分割リサンプリング
- `src/core/uvdoc.ts`: ローカルONNX推論と5×5編集格子への変換
- `src/core/pdf.ts`: JPEGを再圧縮せず格納する画像PDF
- `public/sw.js`: PWAのアプリシェル／実行資産キャッシュ
- `docs/requirements.md`: 合意済み要件と段階計画

## ライセンス

アプリ本体のライセンスは未指定です。公開リポジトリへライセンスを付与する場合は、利用方針を決めてから追加してください。同梱モデルと依存物の表示は`THIRD_PARTY_NOTICES.md`と`public/models/README.md`を参照してください。
