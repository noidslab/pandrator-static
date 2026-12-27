"""Opt-in Firefox experiment: keep the pinned FP16 model's Clip and Pad in FP32.

Requires onnx==1.19.1 in an isolated environment; not part of the normal build.
Usage: python convert-mixed.py upstream-fp16.onnx mixed-model.onnx
"""
from pathlib import Path
import hashlib
import json
import sys
import onnx
from onnx import helper, TensorProto

source, out = map(Path, sys.argv[1:])
expected = 'ba4527a874b42b21e35f468c10d326fdff3c7fc8cac1f85e9eb6c0dfc35c334a'
assert hashlib.sha256(source.read_bytes()).hexdigest() == expected
model = onnx.load(source)
nodes = []
patched = []
for node in model.graph.node:
    if node.op_type not in ('Clip', 'Pad'):
        nodes.append(node)
        continue
    for i, name in enumerate(node.input):
        if not name or (node.op_type == 'Pad' and i not in (0, 2)):
            continue
        cast_name = f'{node.name}_fp32_input_{i}'
        nodes.append(helper.make_node('Cast', [name], [cast_name], name=cast_name, to=TensorProto.FLOAT))
        node.input[i] = cast_name
    output = node.output[0]
    node.output[0] = f'{node.name}_fp32_output'
    nodes.append(node)
    nodes.append(helper.make_node('Cast', [node.output[0]], [output], name=f'{node.name}_restore_fp16', to=TensorProto.FLOAT16))
    patched.append(node.name)
assert len(patched) == 3
model.graph.ClearField('node')
model.graph.node.extend(nodes)
onnx.checker.check_model(model, full_check=True)
out.parent.mkdir(parents=True, exist_ok=True)
onnx.save(model, out)
print(json.dumps({'sourceSha256': expected, 'outputSha256': hashlib.sha256(out.read_bytes()).hexdigest(),
                  'bytes': out.stat().st_size, 'patchedNodes': patched}))
