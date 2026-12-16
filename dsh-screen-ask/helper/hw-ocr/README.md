# 本地手写 OCR 资源说明

本目录包含纯本地离线文字识别所需的最小运行时、模型与常用字表，仅在 Windows OCR 不可用或识别结果明显不可信时启用。

- `runtime/ort.wasm.min.mjs`、`runtime/ort-wasm-simd-threaded.mjs`、`runtime/ort-wasm-simd-threaded.wasm`
  - 来源：onnxruntime-web 1.31.1（npm 包 `onnxruntime-web`），Microsoft / ONNX Runtime 项目。
  - 许可：MIT License（https://github.com/microsoft/onnxruntime）。
- `models/PP-OCRv5_mobile_det.onnx`、`models/PP-OCRv5_mobile_rec.onnx`、`models/PP-OCRv5_mobile_rec.dict.json`
  - 来源：PaddleOCR PP-OCRv5 移动版中文/中英文检测与识别推理模型及字典（ONNX 版本），取自 Hugging Face 仓库 `nakamura196/ppocrv5-mobile-web-onnx`（https://huggingface.co/nakamura196/ppocrv5-mobile-web-onnx，由官方模型经 paddle2onnx 转换）。
  - 许可：Apache License 2.0（https://github.com/PaddlePaddle/PaddleOCR）。
- `common-chars.txt`
  - 来源：通用规范汉字表常用字 3500 字，整理自 GitHub 仓库 `shengdoushi/common-standard-chinese-characters-table`（https://github.com/shengdoushi/common-standard-chinese-characters-table）。
  - 用途：仅用于本地判断 Windows OCR 结果中罕见字/乱码比例，从而决定是否启用手写 OCR 回退；不参与识别解码。
- `lexicon.txt.gz`
  - 来源：从 jieba 中文分词项目词典（https://github.com/fxsjy/jieba，MIT License）选取约 2.4 万高频多字词与常用单字，并补充少量实验手写领域词及权重后压缩为 gzip；用于本地 CTC 候选的语言模型重排，不作为云端词典服务。

运行时只从本目录加载上述文件，不发起网络请求；识别过程完全在本机完成，不上传图片或识别结果。
