// The pinned speech models: English and Vietnamese transducers and the shared Silero VAD, each
// file with its upstream URL, size and SHA-256. The CLI downloads and checks them into its cache;
// the website serves the same files itself and checks them in the browser.

export interface ModelFile {
  dir: string;
  name: string;
  url: string;
  bytes: number;
  sha256: string;
}

export interface ModelSpec {
  id: string;
  label: string;
  language: 'en' | 'vi';
  license: string;
  files: ModelFile[];
}

/** Silero VAD, shared by both languages (stored once). */
export const VAD: ModelFile = {
  dir: 'silero-vad',
  name: 'silero_vad.onnx',
  url: 'https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/silero_vad.onnx',
  bytes: 643854,
  sha256: '9e2449e1087496d8d4caba907f23e0bd3f78d91fa552479bb9c23ac09cbb1fd6',
};

const EN_BASE = 'https://huggingface.co/csukuangfj/sherpa-onnx-zipformer-small-en-2023-06-26/resolve/e8add5377a6cb7b629b5a0e08d6afe7a73442814/';
const VI_BASE = 'https://huggingface.co/g-group-ai-lab/gipformer1.5-68M-rnnt/resolve/dd9227dcd8705c13f33bdbe59728d546ab94480f/';

const hf = (base: string, dir: string, name: string, bytes: number, sha256: string): ModelFile => ({ dir, name, url: base + name, bytes, sha256 });

export const MODELS: Record<string, ModelSpec> = {
  'en-zipformer-small': {
    id: 'en-zipformer-small',
    label: 'English (Zipformer small)',
    language: 'en',
    license: 'Apache-2.0',
    files: [
      hf(EN_BASE, 'en-zipformer-small', 'encoder-epoch-99-avg-1.int8.onnx', 26015366, '3a6ac78a31cc2c60ca8c1e2e2f43c878fbbcaf051ada4900e0a42ef8ba53d375'),
      hf(EN_BASE, 'en-zipformer-small', 'decoder-epoch-99-avg-1.onnx', 2092621, '1621a13eaa7f6fc52380f025ee2a6a05b56a87754ab5a0f4f580a3928f3467a2'),
      hf(EN_BASE, 'en-zipformer-small', 'joiner-epoch-99-avg-1.int8.onnx', 259335, '6b183b6ec656e4d3ca6b86d0aeca992dac14df80aae6b416d7c068d0ff2bd4d7'),
      hf(EN_BASE, 'en-zipformer-small', 'tokens.txt', 5048, '49e3c2646595fd907228b3c6787069658f67b17377c60aeb8619c4551b2316fb'),
    ],
  },
  'vi-gipformer-1.5': {
    id: 'vi-gipformer-1.5',
    label: 'Vietnamese (Gipformer 1.5)',
    language: 'vi',
    license: 'MIT',
    files: [
      hf(VI_BASE, 'vi-gipformer-1.5', 'encoder.int8.onnx', 70876359, 'b528768939c7711a889be81a718ea7f2ee50d0d2d384d53f399e15b44bd9408c'),
      hf(VI_BASE, 'vi-gipformer-1.5', 'decoder.onnx', 5165084, 'ea584ee86d6f74191f934f8b950013adcb2c33483785aa8b1b44fff3a7b30069'),
      hf(VI_BASE, 'vi-gipformer-1.5', 'joiner.int8.onnx', 1033417, '12636559d135315f002a1e1b477077d415e888477378db0fd450aee5b21ac551'),
      hf(VI_BASE, 'vi-gipformer-1.5', 'tokens.txt', 25847, 'f536d03c2e95ebd2930cf0abec88e823bd17d3c1933da7ae6a82db3b80605e15'),
    ],
  },
};
