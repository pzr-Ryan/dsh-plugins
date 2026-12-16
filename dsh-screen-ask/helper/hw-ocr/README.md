# 本地手写 OCR 资源说明

本目录包含纯本地离线文字识别所需的最小运行时与模型，仅在 Windows OCR 不可用或识别文字过少时启用。

- `runtime/ort.wasm.min.mjs`、`runtime/ort-wasm-simd-threaded.mjs`、`runtime/ort-wasm-simd-threaded.wasm`
  - 来源：onnxruntime-web 1.31.1（npm 包 `onnxruntime-web`），Microsoft / ONNX Runtime 项目。
  - 许可：MIT License（https://github.com/microsoft/onnxruntime）。
- `models/ch_PP-OCRv4_det_infer.onnx`、`models/ch_PP-OCRv4_rec_infer.onnx`、`models/ppocr_keys_v1.txt`
  - 来源：PaddleOCR PP-OCRv4 中文检测 / 识别推理模型与字典，版本取自 npm 包 `@gutenye/ocr-models@1.4.2`。
  - 许可：Apache License 2.0（https://github.com/PaddlePaddle/PaddleOCR）。

运行时只从本目录加载上述文件，不发起网络请求，也不会上传识别结果之外的任何内容。
