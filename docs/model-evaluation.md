# 曲面補正モデル評価

## 結論

初期の自動補正候補には **UVDoc** を採用する。モデルは紙面の高解像度画像を直接生成するのではなく、`45 x 31` の粗い backward mapping grid を予測する。このグリッドを手動編集可能なメッシュの初期値として利用し、最終的な高解像度リサンプリングはアプリ側で行う。

この分離により、モデルが未ロード、未対応、または誤検出した場合も、四隅とメッシュを手動調整して処理を完遂できる。画像をネットワークへ送る必要もない。

## 採用候補: UVDoc

| 項目 | 内容 |
| --- | --- |
| 原著 | [UVDoc: Neural Grid-based Document Unwarping](https://arxiv.org/html/2302.02887v2) |
| 原著実装 | [tanguymagne/UVDoc](https://github.com/tanguymagne/UVDoc) |
| 原著コードのライセンス | [MIT](https://github.com/tanguymagne/UVDoc/blob/main/LICENSE) |
| 既成ONNX | [PaddlePaddle/UVDoc_onnx](https://huggingface.co/PaddlePaddle/UVDoc_onnx) |
| ONNX配布物の表示ライセンス | Apache-2.0 |
| 配布元ONNX | [`inference.onnx`](https://huggingface.co/PaddlePaddle/UVDoc_onnx/blob/main/inference.onnx)、31.7 MB |
| 配布元SHA-256 | `54cab30dc2cf347b4f3d6971c833b1c3d84f5ef17280f1f6d15796bff20e63d6` |
| 同梱モデル | `public/models/uvdoc-grid.onnx`、grid-only派生版、約30 MB |
| 同梱モデルSHA-256 | `c6a91a113ef8621002e7223ade45ebd3e09a02c2757d0b0cad99ad9856641221` |
| モデル規模 | 約7.91M（論文表では8M）parameters |
| 原著の入出力 | `488 x 712` RGB画像から `45 x 31` の2D gridと3D meshを推定 |

PaddlePaddleによるONNX配布物と原著リポジトリでは表示ライセンスが異なる。同梱物には配布元のApache-2.0を適用し、原著実装のMIT表示とともに`THIRD_PARTY_NOTICES.md`へ由来を固定した。

### 適合する理由

- 比較対象より小さい。原著論文の比較表では、UVDoc 8M、DocTr 26.9M、DewarpNet 86.9M parametersである。
- 出力が粗い格子なので、ユーザーが動かす四隅・曲面調整点へ接続しやすい。
- 原著ネットワークは畳み込み、BatchNorm、ReLU、concatを中心とする完全畳み込み型で、Transformer型や複数段モデルよりブラウザ移植の範囲を限定しやすい。
- 変形後の画像をモデル自身に生成させず、入力画像の画素をサンプリングできる。印画紙写真で色調を勝手に作り変えない設計にできる。

### 制約

原著が置く前提と、初期製品での扱いを分ける。

- 紙面全体が写り、遮蔽や折り返しがなく、入力前に紙面周辺がタイトに切り抜かれていることが前提。
- 学習用撮影は主としてA4縦の紙で行われ、テクスチャには書籍、論文、雑誌、請求書、楽譜などが含まれる。
- 開いた本を見開きのまま入力する動作は前提外。自動補正時は、中央位置をユーザーが確認したうえで左右を分割し、各ページへ個別適用する。
- プリントされた写真だけを対象にした公式評価はない。3:2や4:3の印画紙写真では自動結果を提案値として扱い、四隅・メッシュを必ず編集可能にする。写真向け対応を公称する前に独自データで検証する。
- 強い影、白い机上の白い紙、紙面がフレーム外へ出る画像、指による遮蔽、ページの折り返しでは失敗を想定する。
- モデルの2D gridは逆写像である。アプリ内部のメッシュが順写像なら、意味を曖昧にせず変換層を置く。

### ブラウザ実行上の注意

[ONNX Runtime Webの公式対応表](https://onnxruntime.ai/docs/get-started/with-javascript/web.html)では、macOS上のChrome/EdgeはWebGPUを利用できる一方、SafariのWebGPU execution providerは対応扱いではない。プロトタイプではブラウザ間の再現性を優先し、次の構成を実装した。

- Chrome: `executionProviders: ["wasm"]`
- Safari: `executionProviders: ["wasm"]`
- GitHub PagesでCOOP/COEPヘッダーを追加できない前提から、WASMは単一スレッドに固定する。
- ONNX RuntimeとモデルはGitHub Pagesと同じorigin、リポジトリ相対パスから配信し、入力画像や補正結果を外部へ送らない。
- WebGPUは[対応演算子一覧](https://github.com/microsoft/onnxruntime/blob/main/js/web/docs/webgpu-operators.md)が限定される。原著モデルの出力headにはPReLUがあるが、同一覧にはPReluの記載がない。将来WebGPUを有効化する前に同梱モデルの全演算子を監査し、WASMとの結果差を測る。
- GridSampleや高解像度出力をONNX graphへ追加しない。モデルは粗い格子だけを返し、手動編集後のリサンプリングをアプリ側のCPU処理とCanvasで行う。
- まずFP32版で幾何精度を確立する。FP16やINT8では小さな座標誤差が出力上の画素移動になるため、直線誤差を測ってから採用する。
- GitHub Pagesでは通常COOP/COEPの任意レスポンスヘッダーを設定できない。Safari/WASMでマルチスレッドを前提にせず、実機の単一スレッド性能とメモリを計測する。

## 不採用候補

### DocTr

- [公式リポジトリ](https://github.com/fh2019ustc/DocTr)
- [論文](https://arxiv.org/abs/2110.12942)
- [公式ライセンス](https://github.com/fh2019ustc/DocTr/blob/main/LICENSE.md)は非商用利用に限定し、商用利用には著者の書面許可を要求する。
- 幾何補正GeoTr、照明補正IllTr、segmentationの複数checkpointを使う。GeoTrだけでも論文比較値は26.9M parameters。
- 実装にCUDA固定tensor、固定長query、`unfold`、IllTr内のPython loopとforward中のtensor生成があり、そのままのONNX/WebGPU移植には向かない。
- IllTrは画素自体を生成して陰影を除去するため、印画紙写真の色と階調を保持したい用途には不適合。

ライセンスと実装負荷の両面から、初期版には導入しない。

### DewarpNet

- [公式リポジトリ](https://github.com/cvlab-stonybrook/DewarpNet)
- [公式ライセンス](https://github.com/cvlab-stonybrook/DewarpNet/blob/master/LICENSE)はMIT。
- UVDoc論文の比較値は86.9M parametersで、FP32のparameterデータだけでも概算約348 MBとなる。
- 形状推定とbackward map推定の2モデル構成で、古いPyTorch実装、forward中のNumPy座標生成とCUDA分岐、外部Google Drive checkpointを整理する必要がある。
- Doc3Dの合成画像を中心とした学習で、UVDoc原著はこの見た目と実写の差を課題として挙げている。

MITであっても、GitHub Pages向けの初期ロード、Safari/WASMのメモリ、移植工数の点から採用しない。

## 実施した導入手順

1. 配布元`inference.onnx`を取得し、SHA-256が配布元値と一致することを確認した。
2. 最終画像を生成する`Resize`と`GridSample`を除き、`[1, 2, 45, 31]`の逆写像格子を出力する派生モデルを`scripts/extract-uvdoc-grid.py`で生成した。
3. 派生モデルの入出力をONNX Runtimeでスモークテストし、同梱ファイルのSHA-256を上表へ固定した。
4. 四隅で紙面を`488 x 712`へ切り出し、BGRのfloat32 tensorとして入力する前処理を実装した。
5. `45 x 31` gridを5×5の編集格子へ補間し、四隅をユーザー指定値に固定した。
6. 予測格子が交差する場合は台形格子へ段階的にブレンドし、最後まで不正なら手動補正可能な台形格子を維持する。
7. 最終的な高解像度変形、色調整、JPG・PNG・PDF生成はモデル外で実行する。

## 自動推論失敗時のfallback

`src/core/autoDetect.ts` は、ネットワークや学習モデルを使わないローカル提案を提供する。

- 透明画素が十分あるPNGでは、最大の不透明連結領域を紙面候補にする。
- 通常の不透明画像では、画像外周で最頻の量子化RGBを背景色とし、一定以上の色差を持つ最大連結領域を紙面候補にする。
- 最大辺640 sampleを既定上限として24MP画像でも作業maskを抑える。
- 孤立したゴミは最大連結領域の選択で除外する。
- 信頼できる領域がなければ`null`を返す。その場合、UIは既定の内接四角形を表示し、手動操作へ委ねる。

このfallbackは白い机上の白い紙や複雑な背景を解決するものではなく、モデルの代替品質を主張しない。自動提案は常に手動で修正可能な初期値として扱う。
