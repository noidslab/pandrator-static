// Exact-source-guarded ORT 1.30 FP32 transformations. See README.md.
export function parallelLstm(source) {
  const substitutions = [
    [
      'const workgroup_size_x: u32 = 256;',
      'const workgroup_size_x: u32 = 32;\nvar<workgroup> partial: array<vec4<f32>, 32>;'
    ],
    [
      'let global_idx = workgroup_idx * (workgroup_size_x * workgroup_size_y * workgroup_size_z) + local_idx;',
      'let global_idx = workgroup_idx;'
    ],
    ['for (var k: u32 = 0u; k < I; k++)', 'for (var k: u32 = local_idx; k < I; k += 32u)'],
    ['for (var k: u32 = 0u; k < H; k++)', 'for (var k: u32 = local_idx; k < H; k += 32u)'],
    [
      '  let bb = dir * 8u * H;',
      `  partial[local_idx] = vec4<f32>(gate_i, gate_o, gate_f, gate_c);
  workgroupBarrier();
  for (var stride = 16u; stride > 0u; stride /= 2u) {
    if (local_idx < stride) {
      partial[local_idx] += partial[local_idx + stride];
    }
    workgroupBarrier();
  }
  if (local_idx != 0u) { return; }
  gate_i = partial[0].x;
  gate_o = partial[0].y;
  gate_f = partial[0].z;
  gate_c = partial[0].w;
  let bb = dir * 8u * H;`
    ]
  ];
  for (const [from, to] of substitutions) {
    if (source.split(from).length !== 2)
      throw new Error('Unexpected LSTM shader; refusing replacement');
    source = source.replace(from, to);
  }
  return source;
}

// Chromium adds unused subgroup capability declarations to this shader.
// Accept precisely that observed variant; all arithmetic must still match.
export function isKnownLstmSource(source, expected) {
  const chromium =
    'enable subgroups;\n' +
    expected.replace(
      '        @builtin(num_workgroups) num_workgroups : vec3<u32>) {',
      '        @builtin(subgroup_invocation_id) sg_id : u32,\n        @builtin(subgroup_size) sg_size : u32,\n        @builtin(num_workgroups) num_workgroups : vec3<u32>) {'
    );
  return source === expected || source === chromium;
}

export function unrollConv(source) {
  const block = `      for (var i = 0; i < rowPerThread; i = i + 1) {
        let ACached = mm_Asub[tileRow + i][k];
        acc[i] = BCached0 * ACached.x + acc[i];
        acc[i] = BCached1 * ACached.y + acc[i];
        acc[i] = BCached2 * ACached.z + acc[i];
        acc[i] = BCached3 * ACached.w + acc[i];
      }`;
  if (!source.includes('const rowPerThread = 4;') || source.split(block).length !== 2)
    throw new Error('Unknown convolution loop');
  const unrolled = Array.from(
    { length: 4 },
    (_, i) =>
      `      let ACached${i} = mm_Asub[tileRow + ${i}][k];\n` +
      ['x', 'y', 'z', 'w']
        .map(
          (component, j) => `      acc[${i}] = BCached${j} * ACached${i}.${component} + acc[${i}];`
        )
        .join('\n')
  ).join('\n');
  return source.replace(block, unrolled);
}
