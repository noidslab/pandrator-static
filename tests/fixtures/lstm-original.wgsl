const workgroup_size_x: u32 = 256;
const workgroup_size_y: u32 = 1;
const workgroup_size_z: u32 = 1;
@group(0) @binding(0) var<storage, read> x: array<f32>;
@group(0) @binding(1) var<storage, read> w: array<f32>;
@group(0) @binding(2) var<storage, read> r: array<f32>;
@group(0) @binding(3) var<storage, read> h_prev: array<f32>;
@group(0) @binding(4) var<storage, read> c_prev: array<f32>;
@group(0) @binding(5) var<storage, read> b: array<f32>;
@group(0) @binding(6) var<storage, read_write> h_new: array<f32>;
@group(0) @binding(7) var<storage, read_write> c_new: array<f32>;
@group(0) @binding(8) var<storage, read_write> y_out: array<f32>;
struct Uniforms {
  batch_size: u32,
  input_size: u32,
  hidden_size: u32,
  direction: u32,
  num_directions: u32,
  timestep: u32,
  seq_length: u32,
  clip_value: f32
};
@group(0) @binding(9) var<uniform> uniforms: Uniforms;

alias x_element_t = f32;
alias w_element_t = f32;
alias r_element_t = f32;
alias h_prev_element_t = f32;
alias c_prev_element_t = f32;
alias b_element_t = f32;
alias h_new_element_t = f32;
alias c_new_element_t = f32;
alias y_out_element_t = f32;

fn sigmoid_f(v: f32) -> f32 {
  let clamped = clamp(v, -20.0, 20.0);
  return 1.0 / (1.0 + exp(-clamped));
}
fn tanh_f(v: f32) -> f32 {
  let clamped = clamp(v, -10.0, 10.0);
  return tanh(clamped);
}
fn relu_f(v: f32) -> f32 { return max(0.0, v); }

@compute @workgroup_size(workgroup_size_x, workgroup_size_y, workgroup_size_z)
fn main(@builtin(global_invocation_id) global_id : vec3<u32>,
        @builtin(workgroup_id) workgroup_id : vec3<u32>,
        @builtin(local_invocation_index) local_idx : u32,
        @builtin(local_invocation_id) local_id : vec3<u32>,
        @builtin(num_workgroups) num_workgroups : vec3<u32>) {
  let workgroup_idx = workgroup_id.z * num_workgroups[0] * num_workgroups[1] + workgroup_id.y * num_workgroups[0] + workgroup_id.x;
  let global_idx = workgroup_idx * (workgroup_size_x * workgroup_size_y * workgroup_size_z) + local_idx;
  let H = uniforms.hidden_size;
  let I = uniforms.input_size;
  let B = uniforms.batch_size;
  let dir = uniforms.direction;
  let num_dir = uniforms.num_directions;
  if (global_idx >= B * H) { return; }
  let batch_idx = global_idx / H;
  let j = global_idx % H;

  var gate_i: f32 = 0.0;
  var gate_o: f32 = 0.0;
  var gate_f: f32 = 0.0;
  var gate_c: f32 = 0.0;

  let w_base = dir * 4u * H * I;
  let x_base = (uniforms.timestep * B + batch_idx) * I;
  for (var k: u32 = 0u; k < I; k++) {
    let xv = f32(x[x_base + k]);
    gate_i += xv * f32(w[w_base + j * I + k]);
    gate_o += xv * f32(w[w_base + (H + j) * I + k]);
    gate_f += xv * f32(w[w_base + (2u * H + j) * I + k]);
    gate_c += xv * f32(w[w_base + (3u * H + j) * I + k]);
  }

  let r_base = dir * 4u * H * H;
  let h_base = batch_idx * H;
  for (var k: u32 = 0u; k < H; k++) {
    let hv = f32(h_prev[h_base + k]);
    gate_i += hv * f32(r[r_base + j * H + k]);
    gate_o += hv * f32(r[r_base + (H + j) * H + k]);
    gate_f += hv * f32(r[r_base + (2u * H + j) * H + k]);
    gate_c += hv * f32(r[r_base + (3u * H + j) * H + k]);
  }

  let bb = dir * 8u * H;
  gate_i += f32(b[bb + j]) + f32(b[bb + 4u * H + j]);
  gate_o += f32(b[bb + H + j]) + f32(b[bb + 5u * H + j]);
  gate_f += f32(b[bb + 2u * H + j]) + f32(b[bb + 6u * H + j]);
  gate_c += f32(b[bb + 3u * H + j]) + f32(b[bb + 7u * H + j]);

  let c_base = batch_idx * H;
  let cpv = f32(c_prev[c_base + j]);

  gate_i = sigmoid_f(gate_i);
  gate_f = sigmoid_f(gate_f);
  gate_c = tanh_f(gate_c);

  let cu = gate_f * cpv + gate_i * gate_c;

  gate_o = sigmoid_f(gate_o);
  let hu = gate_o * tanh_f(cu);

  let oi = batch_idx * H + j;
  h_new[oi] = h_new_element_t(hu);
  c_new[oi] = c_new_element_t(cu);

  y_out[((uniforms.timestep * num_dir + dir) * B + batch_idx) * H + j] = y_out_element_t(hu);

}
