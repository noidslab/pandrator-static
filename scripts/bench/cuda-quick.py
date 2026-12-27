"""One warmup + two timed CUDA calls; same FP32 weights/IDs as WebGPU."""
import collections
import hashlib
import json
import pathlib
import time
import numpy as np
import onnxruntime as ort

root = pathlib.Path(__file__).resolve().parents[2]
inputs = json.loads((root / 'bench-results/cuda-input.json').read_text())
weights = root / 'public/models/kokoro/onnx/model_compact.onnx'
ort.preload_dlls(directory='')
options = ort.SessionOptions()
options.intra_op_num_threads = 2
options.enable_profiling = True
options.profile_file_prefix = str(root / 'bench-results/cuda-quick-profile')
start = time.perf_counter()
session = ort.InferenceSession(str(weights), sess_options=options, providers=[
    ('CUDAExecutionProvider', {'cudnn_conv_algo_search': 'HEURISTIC', 'use_tf32': '0'})
])
assert session.get_providers()[0] == 'CUDAExecutionProvider', session.get_providers()
load_ms = (time.perf_counter() - start) * 1000
ids = np.array(inputs['inputIds'], dtype=np.int64).reshape(inputs['dims'])
voices = np.fromfile(root / 'public/models/kokoro/voices/af_heart.bin', dtype=np.float32).reshape(510, 256)
feeds = {'input_ids': ids, 'style': voices[min(ids.shape[-1]-2, 509)][None, :], 'speed': np.array([1], dtype=np.float32)}
results = []
for i in range(3):
    start = time.perf_counter()
    pcm = session.run(None, feeds)[0].reshape(-1)
    ms = (time.perf_counter() - start) * 1000
    assert np.isfinite(pcm).all() and 0.001 < np.max(np.abs(pcm)) < 2
    results.append({'warmup': i == 0, 'inferenceMs': ms, 'samples': pcm.size,
        'audioSeconds': pcm.size / 24000, 'realtimeFactor': pcm.size / 24 / ms,
        'peak': float(np.max(np.abs(pcm))), 'rms': float(np.sqrt(np.mean(pcm**2)))})
profile_path = session.end_profiling()
events = json.loads(pathlib.Path(profile_path).read_text())
providers = collections.Counter(e.get('args', {}).get('provider') for e in events if e.get('args', {}).get('provider'))
assert providers['CUDAExecutionProvider'] > 0, providers
report = {'ok': True, 'runtime': ort.__version__, 'platform': 'WSL Linux CUDA', 'precision': 'FP32, TF32 disabled',
    'concurrentUserGpuWork': True, 'profilingEnabled': True, 'preprocessingExcluded': True,
    'text': inputs['text'], 'tokens': ids.size, 'loadMs': load_ms, 'providers': dict(providers),
    'weightsSha256': hashlib.file_digest(weights.open('rb'), 'sha256').hexdigest(), 'results': results}
(root / 'bench-results/cuda-quick.json').write_text(json.dumps(report, indent=2))
print(json.dumps(report), flush=True)
