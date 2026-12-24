#[cfg(not(target_family = "wasm"))]
mod export;
#[cfg(not(target_family = "wasm"))]
pub use export::{cs2_maps_root, load_map_mesh};

const FOV_COSINE: f32 = 0.573_576_436_351_046_2;
const HIT_TOLERANCE: f32 = 2.0;
const TARGET_HEIGHTS: [fn(f32) -> f32; 3] = [
    |duck| 64.0 - 18.0 * duck,
    |duck| 50.0 - 12.0 * duck,
    |duck| 38.0 - 8.0 * duck,
];
const NON_OCCLUDING: &[&str] = &[
    "blocksound",
    "chainlink",
    "glass",
    "grenadeclip",
    "ladder",
    "metalgrate",
    "npcclip",
    "passbullets",
    "playerclip",
    "sky",
];

#[derive(Clone, Copy, Debug)]
pub struct VisibilityRow {
    pub viewer_origin: [f32; 3],
    pub viewer_duck: f32,
    pub viewer_pitch: f32,
    pub viewer_yaw: f32,
    pub target_origin: [f32; 3],
    pub target_duck: f32,
}

#[derive(Debug)]
pub struct Mesh {
    triangles: Vec<Triangle>,
    nodes: Vec<BvhNode>,
    root: Option<u32>,
    /// What each run of triangles is made of, with the index it starts at.
    surfaces: Vec<(u32, String)>,
}

#[derive(Clone, Copy, Debug)]
struct Triangle {
    a: [f32; 3],
    b: [f32; 3],
    c: [f32; 3],
}

#[derive(Clone, Copy, Debug)]
struct Aabb {
    min: [f32; 3],
    max: [f32; 3],
}

#[derive(Clone, Copy, Debug)]
struct BvhNode {
    bounds: Aabb,
    left: u32,
    right: u32,
}

impl Mesh {
    pub fn from_triangles(faces: impl IntoIterator<Item = [[f32; 3]; 3]>) -> Self {
        let triangles = faces
            .into_iter()
            .map(|[a, b, c]| Triangle { a, b, c })
            .collect::<Vec<_>>();
        let (nodes, root) = build_bvh(&triangles);
        Self {
            triangles,
            nodes,
            root,
            surfaces: Vec::new(),
        }
    }

    /// Walls with what they are made of: the material of each run of them, by
    /// where it starts.
    pub fn of_surfaces(faces: Vec<[[f32; 3]; 3]>, surfaces: Vec<(u32, String)>) -> Self {
        Self {
            surfaces,
            ..Self::from_triangles(faces)
        }
    }

    #[cfg(test)]
    pub fn axis_aligned_box(extents: [f32; 3], translation: [f32; 3]) -> Self {
        let half = [extents[0] * 0.5, extents[1] * 0.5, extents[2] * 0.5];
        let min = [
            translation[0] - half[0],
            translation[1] - half[1],
            translation[2] - half[2],
        ];
        let max = [
            translation[0] + half[0],
            translation[1] + half[1],
            translation[2] + half[2],
        ];
        let p = |x, y, z| [x, y, z];
        Self::from_triangles([
            [
                p(min[0], min[1], min[2]),
                p(min[0], max[1], min[2]),
                p(min[0], max[1], max[2]),
            ],
            [
                p(min[0], min[1], min[2]),
                p(min[0], max[1], max[2]),
                p(min[0], min[1], max[2]),
            ],
            [
                p(max[0], min[1], min[2]),
                p(max[0], min[1], max[2]),
                p(max[0], max[1], max[2]),
            ],
            [
                p(max[0], min[1], min[2]),
                p(max[0], max[1], max[2]),
                p(max[0], max[1], min[2]),
            ],
            [
                p(min[0], min[1], min[2]),
                p(max[0], min[1], min[2]),
                p(max[0], min[1], max[2]),
            ],
            [
                p(min[0], min[1], min[2]),
                p(max[0], min[1], max[2]),
                p(min[0], min[1], max[2]),
            ],
            [
                p(min[0], max[1], min[2]),
                p(min[0], max[1], max[2]),
                p(max[0], max[1], max[2]),
            ],
            [
                p(min[0], max[1], min[2]),
                p(max[0], max[1], max[2]),
                p(max[0], max[1], min[2]),
            ],
            [
                p(min[0], min[1], min[2]),
                p(min[0], max[1], min[2]),
                p(max[0], max[1], min[2]),
            ],
            [
                p(min[0], min[1], min[2]),
                p(max[0], max[1], min[2]),
                p(max[0], min[1], min[2]),
            ],
            [
                p(min[0], min[1], max[2]),
                p(max[0], min[1], max[2]),
                p(max[0], max[1], max[2]),
            ],
            [
                p(min[0], min[1], max[2]),
                p(max[0], max[1], max[2]),
                p(min[0], max[1], max[2]),
            ],
        ])
    }

    pub fn closest_hit(&self, origin: [f32; 3], direction: [f32; 3], max_t: f32) -> Option<f32> {
        self.closest_surface(origin, direction, max_t)
            .map(|(distance, _)| distance)
    }

    /// The closest hit and which way the surface there faces, on the side the ray comes from.
    pub fn closest_surface(
        &self,
        origin: [f32; 3],
        direction: [f32; 3],
        max_t: f32,
    ) -> Option<(f32, [f32; 3])> {
        let (distance, index) = self.closest_triangle(origin, direction, max_t)?;
        let Triangle { a, b, c } = self.triangles[index as usize];
        let normal = cross(sub(b, a), sub(c, a));
        let toward = if dot(normal, direction) > 0.0 {
            -1.0
        } else {
            1.0
        };
        let size = toward / length(normal).max(f32::MIN_POSITIVE);
        Some((distance, normal.map(|value| value * size)))
    }

    /// The game's name for what the closest thing in the way is made of.
    pub fn surface(&self, origin: [f32; 3], direction: [f32; 3], max_t: f32) -> Option<&str> {
        let (_, index) = self.closest_triangle(origin, direction, max_t)?;
        let next = self.surfaces.partition_point(|(start, _)| *start <= index);
        Some(self.surfaces.get(next.checked_sub(1)?)?.1.as_str())
    }

    /// How much of the sound of something walls keep from an ear, from 0 to 1. Sound
    /// gets round corners, so it is also tried from a little beside and above both.
    pub fn muffled(&self, source: [f32; 3], ear: [f32; 3]) -> f32 {
        const REACH: f32 = 56.0;
        let free = |from: [f32; 3], to: [f32; 3]| !self.blocked(from, sub(to, from), 0.995);
        let way = sub(ear, source);
        let across = length([way[0], way[1], 0.0]).max(1.0);
        let side = [-way[1] / across * REACH, way[0] / across * REACH, 0.0];
        let around = [[0.0; 3], side, side.map(|value| -value), [0.0, 0.0, REACH]];
        // Only from places that are not behind a wall themselves.
        let beside = |at: [f32; 3]| {
            around
                .map(|step| std::array::from_fn(|axis| at[axis] + step[axis]))
                .into_iter()
                .filter(|place| *place == at || free(at, *place))
                .collect::<Vec<[f32; 3]>>()
        };
        if free(source, ear) {
            return 0.0;
        }
        let (sources, ears) = (beside(source), beside(ear));
        let ways = sources.len() * ears.len() - 1;
        if ways == 0 {
            return 1.0;
        }
        let open = sources
            .iter()
            .flat_map(|from| ears.iter().map(move |to| (*from, *to)))
            .filter(|(from, to)| free(*from, *to))
            .count();
        // One way round is already much better than none.
        1.0 - 0.8 * (open as f32 / ways as f32).sqrt()
    }

    /// The triangles that touch a box.
    pub fn within(&self, min: [f32; 3], max: [f32; 3]) -> impl Iterator<Item = [[f32; 3]; 3]> {
        let mut stack = Vec::from_iter(self.root);
        let mut found = Vec::new();
        while let Some(index) = stack.pop() {
            let node = self.nodes[index as usize];
            if (0..3)
                .any(|axis| node.bounds.max[axis] < min[axis] || node.bounds.min[axis] > max[axis])
            {
                continue;
            }
            if node.right == u32::MAX {
                let Triangle { a, b, c } = self.triangles[node.left as usize];
                found.push([a, b, c]);
            } else {
                stack.extend([node.left, node.right]);
            }
        }
        found.into_iter()
    }

    /// Whether anything is in the way, which is quicker than asking what.
    pub fn blocked(&self, origin: [f32; 3], direction: [f32; 3], max_t: f32) -> bool {
        self.search(origin, direction, max_t, true).is_some()
    }

    fn closest_triangle(
        &self,
        origin: [f32; 3],
        direction: [f32; 3],
        max_t: f32,
    ) -> Option<(f32, u32)> {
        self.search(origin, direction, max_t, false)
    }

    /// Goes through the boxes from near to far, so that what is found first
    /// rules out most of the others. With `any` the first find is enough.
    fn search(
        &self,
        origin: [f32; 3],
        direction: [f32; 3],
        max_t: f32,
        any: bool,
    ) -> Option<(f32, u32)> {
        let ray = Ray::new(origin, direction);
        let mut now = self.root?;
        ray.enters(&self.nodes[now as usize].bounds, max_t)?;
        // Every split halves what is left, so 64 is more than there can be.
        let mut later = [(0_u32, 0.0_f32); 64];
        let mut waiting = 0;
        let mut closest = None;
        let mut limit = max_t;
        loop {
            let node = &self.nodes[now as usize];
            if node.right == u32::MAX {
                let triangle = self.triangles[node.left as usize];
                if let Some(distance) = triangle_hit(origin, direction, triangle, limit) {
                    closest = Some((distance, node.left));
                    limit = distance;
                    if any {
                        return closest;
                    }
                }
            } else {
                let [left, right] = [node.left, node.right]
                    .map(|child| ray.enters(&self.nodes[child as usize].bounds, limit));
                let (first, second) = match (left, right) {
                    (Some(a), Some(b)) if b < a => (Some(node.right), Some((node.left, a))),
                    (Some(_), Some(b)) => (Some(node.left), Some((node.right, b))),
                    (Some(_), None) => (Some(node.left), None),
                    (None, Some(_)) => (Some(node.right), None),
                    (None, None) => (None, None),
                };
                if let Some(second) = second {
                    later[waiting] = second;
                    waiting += 1;
                }
                if let Some(first) = first {
                    now = first;
                    continue;
                }
            }
            loop {
                if waiting == 0 {
                    return closest;
                }
                waiting -= 1;
                let (next, enters) = later[waiting];
                if enters <= limit {
                    now = next;
                    break;
                }
            }
        }
    }
}

/// A ray, made ready to be held against many boxes.
struct Ray {
    origin: [f32; 3],
    inverse: [f32; 3],
}

impl Ray {
    fn new(origin: [f32; 3], direction: [f32; 3]) -> Self {
        Self {
            origin,
            // Along an axis that it does not move on, it is in a box or never.
            inverse: direction.map(|part| if part.abs() < 1e-8 { 1e30 } else { 1.0 / part }),
        }
    }

    /// Where it enters a box, unless it misses it or gets there too late.
    #[inline]
    fn enters(&self, bounds: &Aabb, max_t: f32) -> Option<f32> {
        let mut first = 0.0_f32;
        let mut last = max_t;
        for axis in 0..3 {
            let a = (bounds.min[axis] - self.origin[axis]) * self.inverse[axis];
            let b = (bounds.max[axis] - self.origin[axis]) * self.inverse[axis];
            let (near, far) = if a < b { (a, b) } else { (b, a) };
            if near > first {
                first = near;
            }
            if far < last {
                last = far;
            }
        }
        (first <= last).then_some(first)
    }
}

pub fn visible_rows(rows: &[VisibilityRow], mesh: &Mesh) -> Vec<bool> {
    let mut visible = vec![false; rows.len()];
    for (index, row) in rows.iter().enumerate() {
        let origin = eye(row.viewer_origin, row.viewer_duck);
        let view = view_direction(row.viewer_pitch, row.viewer_yaw);
        for height in TARGET_HEIGHTS {
            let target = [
                row.target_origin[0],
                row.target_origin[1],
                row.target_origin[2] + height(row.target_duck),
            ];
            let offset = sub(target, origin);
            let distance = length(offset);
            if distance <= 0.0 {
                continue;
            }
            let direction = [
                offset[0] / distance,
                offset[1] / distance,
                offset[2] / distance,
            ];
            if dot(view, direction) < FOV_COSINE {
                continue;
            }
            let blocked = mesh
                .closest_hit(origin, direction, distance)
                .is_some_and(|hit| hit < distance - HIT_TOLERANCE);
            if !blocked {
                visible[index] = true;
                break;
            }
        }
    }
    visible
}

#[cfg(not(target_family = "wasm"))]
fn load_glb(path: &std::path::Path) -> Option<Mesh> {
    let bytes = std::fs::read(path).ok()?;
    let gltf = gltf::Gltf::from_slice(&bytes).ok()?;
    let blob = gltf.blob.as_deref()?;
    let mut triangles = Vec::new();
    let mut surfaces = Vec::new();
    for scene in gltf.scenes() {
        for node in scene.nodes() {
            collect_node(node, blob, &mut triangles, &mut surfaces);
        }
    }
    if triangles.is_empty() {
        return None;
    }
    Some(Mesh::of_surfaces(triangles, surfaces))
}

/// The game's name for what shapes are made of, if they are in anyone's way:
/// `stops` says what they are there to stop.
pub fn blocks<'a>(stops: &str, surface: &'a str) -> Option<&'a str> {
    let plain = surface.is_empty() || surface.eq_ignore_ascii_case("default");
    let known = ["window", "group"].contains(&stops);
    (occludes(stops) && occludes(surface)).then_some(if known && !plain {
        surface
    } else {
        "default"
    })
}

/// Shapes are called after what they stop and what they are made of.
#[cfg(not(target_family = "wasm"))]
fn surface_name(mesh_name: &str) -> &str {
    let name = mesh_name.strip_prefix("physics_").unwrap_or(mesh_name);
    ["window_", "group_"]
        .into_iter()
        .find_map(|group| name.strip_prefix(group))
        .unwrap_or("default")
}

#[cfg(not(target_family = "wasm"))]
fn collect_node(
    node: gltf::Node<'_>,
    blob: &[u8],
    triangles: &mut Vec<[[f32; 3]; 3]>,
    surfaces: &mut Vec<(u32, String)>,
) {
    if let Some(mesh) = node.mesh() {
        let mesh_name = mesh.name().unwrap_or_default();
        let node_name = node.name().unwrap_or_default();
        if occludes(mesh_name) || (mesh_name.is_empty() && occludes(node_name)) {
            surfaces.push((triangles.len() as u32, surface_name(mesh_name).to_owned()));
            for primitive in mesh.primitives() {
                collect_primitive(primitive, blob, triangles);
            }
        }
    }
    for child in node.children() {
        collect_node(child, blob, triangles, surfaces);
    }
}

#[cfg(not(target_family = "wasm"))]
fn collect_primitive(
    primitive: gltf::Primitive<'_>,
    blob: &[u8],
    triangles: &mut Vec<[[f32; 3]; 3]>,
) {
    if primitive.mode() != gltf::mesh::Mode::Triangles {
        return;
    }
    let reader = primitive.reader(|buffer| (buffer.index() == 0).then_some(blob));
    let Some(positions) = reader.read_positions() else {
        return;
    };
    // VRF writes Source-inch vertices and a glTF metres / Y-up node matrix.
    // Demo ticks are Source-space, and Python concatenates local scene geometry,
    // so line-of-sight must use the untransformed positions.
    let positions = positions.collect::<Vec<_>>();
    if let Some(indices) = reader.read_indices() {
        let indices = indices.into_u32().collect::<Vec<_>>();
        for chunk in indices.chunks_exact(3) {
            triangles.push([
                positions[chunk[0] as usize],
                positions[chunk[1] as usize],
                positions[chunk[2] as usize],
            ]);
        }
    } else {
        for chunk in positions.chunks_exact(3) {
            triangles.push([chunk[0], chunk[1], chunk[2]]);
        }
    }
}

fn occludes(name: &str) -> bool {
    let folded = name.to_ascii_lowercase();
    !NON_OCCLUDING.iter().any(|token| folded.contains(token))
}

fn build_bvh(triangles: &[Triangle]) -> (Vec<BvhNode>, Option<u32>) {
    if triangles.is_empty() {
        return (Vec::new(), None);
    }
    let mut nodes = Vec::with_capacity(triangles.len() * 2);
    let mut indices = (0..triangles.len() as u32).collect::<Vec<_>>();
    let root = build_range(triangles, &mut indices, &mut nodes);
    (nodes, Some(root))
}

fn build_range(triangles: &[Triangle], indices: &mut [u32], nodes: &mut Vec<BvhNode>) -> u32 {
    let bounds = indices
        .iter()
        .map(|index| triangle_bounds(triangles[*index as usize]))
        .reduce(union)
        .expect("range");
    if indices.len() == 1 {
        let id = nodes.len() as u32;
        nodes.push(BvhNode {
            bounds,
            left: indices[0],
            right: u32::MAX,
        });
        return id;
    }
    let axis = longest_axis(bounds);
    indices.sort_by(|left, right| {
        centroid(triangles[*left as usize])[axis]
            .partial_cmp(&centroid(triangles[*right as usize])[axis])
            .unwrap_or(std::cmp::Ordering::Equal)
    });
    let mid = indices.len() / 2;
    let (left_indices, right_indices) = indices.split_at_mut(mid);
    let left = build_range(triangles, left_indices, nodes);
    let right = build_range(triangles, right_indices, nodes);
    let id = nodes.len() as u32;
    nodes.push(BvhNode {
        bounds,
        left,
        right,
    });
    id
}

fn triangle_bounds(triangle: Triangle) -> Aabb {
    Aabb {
        min: [
            triangle.a[0].min(triangle.b[0]).min(triangle.c[0]),
            triangle.a[1].min(triangle.b[1]).min(triangle.c[1]),
            triangle.a[2].min(triangle.b[2]).min(triangle.c[2]),
        ],
        max: [
            triangle.a[0].max(triangle.b[0]).max(triangle.c[0]),
            triangle.a[1].max(triangle.b[1]).max(triangle.c[1]),
            triangle.a[2].max(triangle.b[2]).max(triangle.c[2]),
        ],
    }
}

fn union(left: Aabb, right: Aabb) -> Aabb {
    Aabb {
        min: [
            left.min[0].min(right.min[0]),
            left.min[1].min(right.min[1]),
            left.min[2].min(right.min[2]),
        ],
        max: [
            left.max[0].max(right.max[0]),
            left.max[1].max(right.max[1]),
            left.max[2].max(right.max[2]),
        ],
    }
}

fn longest_axis(bounds: Aabb) -> usize {
    let extents = [
        bounds.max[0] - bounds.min[0],
        bounds.max[1] - bounds.min[1],
        bounds.max[2] - bounds.min[2],
    ];
    if extents[1] > extents[0] && extents[1] >= extents[2] {
        1
    } else if extents[2] > extents[0] && extents[2] >= extents[1] {
        2
    } else {
        0
    }
}

fn centroid(triangle: Triangle) -> [f32; 3] {
    [
        (triangle.a[0] + triangle.b[0] + triangle.c[0]) / 3.0,
        (triangle.a[1] + triangle.b[1] + triangle.c[1]) / 3.0,
        (triangle.a[2] + triangle.b[2] + triangle.c[2]) / 3.0,
    ]
}

fn triangle_hit(
    origin: [f32; 3],
    direction: [f32; 3],
    triangle: Triangle,
    max_t: f32,
) -> Option<f32> {
    let edge1 = sub(triangle.b, triangle.a);
    let edge2 = sub(triangle.c, triangle.a);
    let pvec = cross(direction, edge2);
    let det = dot(edge1, pvec);
    if det.abs() < 1e-8 {
        return None;
    }
    let inv = 1.0 / det;
    let tvec = sub(origin, triangle.a);
    let u = dot(tvec, pvec) * inv;
    if !(0.0..=1.0).contains(&u) {
        return None;
    }
    let qvec = cross(tvec, edge1);
    let v = dot(direction, qvec) * inv;
    if v < 0.0 || u + v > 1.0 {
        return None;
    }
    let t = dot(edge2, qvec) * inv;
    (t > 1e-4 && t <= max_t).then_some(t)
}

pub(crate) fn eye(origin: [f32; 3], duck: f32) -> [f32; 3] {
    [origin[0], origin[1], origin[2] + 64.0 - 18.0 * duck]
}

fn view_direction(pitch_degrees: f32, yaw_degrees: f32) -> [f32; 3] {
    let pitch = pitch_degrees.to_radians();
    let yaw = yaw_degrees.to_radians();
    [
        pitch.cos() * yaw.cos(),
        pitch.cos() * yaw.sin(),
        -pitch.sin(),
    ]
}

fn sub(first: [f32; 3], second: [f32; 3]) -> [f32; 3] {
    [
        first[0] - second[0],
        first[1] - second[1],
        first[2] - second[2],
    ]
}

fn cross(first: [f32; 3], second: [f32; 3]) -> [f32; 3] {
    [
        first[1] * second[2] - first[2] * second[1],
        first[2] * second[0] - first[0] * second[2],
        first[0] * second[1] - first[1] * second[0],
    ]
}

fn dot(first: [f32; 3], second: [f32; 3]) -> f32 {
    first[0] * second[0] + first[1] * second[1] + first[2] * second[2]
}

fn length(vector: [f32; 3]) -> f32 {
    dot(vector, vector).sqrt()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn row(yaw: f32, target: [f32; 3]) -> VisibilityRow {
        VisibilityRow {
            viewer_origin: [0.0, 0.0, 0.0],
            viewer_duck: 0.0,
            viewer_pitch: 0.0,
            viewer_yaw: yaw,
            target_origin: target,
            target_duck: 0.0,
        }
    }

    #[test]
    fn walls_muffle_unless_there_is_a_way_round() {
        let ears = [[-100.0, 0.0, 0.0], [100.0, 0.0, 0.0]];
        let wall = |size: f32| Mesh::axis_aligned_box([10.0, size, size], [0.0; 3]);
        assert_eq!(wall(400.0).muffled(ears[0], ears[1]), 1.0);
        let pillar = wall(40.0).muffled(ears[0], ears[1]);
        assert!(pillar > 0.0 && pillar < 0.5, "{pillar}");
        assert_eq!(wall(400.0).muffled(ears[0], [-50.0, 90.0, 0.0]), 0.0);
    }

    #[test]
    fn surfaces_are_named_without_what_they_stop() {
        assert_eq!(surface_name("physics_group_wood_plank"), "wood_plank");
        assert_eq!(surface_name("physics_window_concrete"), "concrete");
        assert_eq!(surface_name("physics_group"), "default");
    }

    #[test]
    fn surfaces_face_whoever_looks_at_them() {
        let wall = Mesh::axis_aligned_box([1.0, 4.0, 100.0], [5.0, 0.0, 64.0]);
        let (distance, normal) = wall
            .closest_surface([0.0, 0.0, 64.0], [1.0, 0.0, 0.0], 100.0)
            .unwrap();
        assert!((distance - 4.5).abs() < 1e-3 && normal[0] < -0.99);
        let (_, normal) = wall
            .closest_surface([20.0, 0.0, 64.0], [-1.0, 0.0, 0.0], 100.0)
            .unwrap();
        assert!(normal[0] > 0.99);
    }

    #[test]
    fn map_geometry_blocks_visibility() {
        let wall = Mesh::axis_aligned_box([1.0, 4.0, 100.0], [5.0, 0.0, 64.0]);
        let rows = [row(0.0, [10.0, 0.0, 0.0]), row(90.0, [0.0, 10.0, 0.0])];
        assert_eq!(visible_rows(&rows, &wall), vec![false, true]);
    }

    #[test]
    fn finds_the_triangles_around_a_place() {
        let mesh = Mesh::axis_aligned_box([10.0, 10.0, 10.0], [100.0, 0.0, 0.0]);
        assert_eq!(mesh.within([-200.0; 3], [200.0; 3]).count(), 12);
        // Only the side that faces it, and what touches that.
        let near = mesh.within([90.0, -1.0, -1.0], [96.0, 1.0, 1.0]);
        assert!(near.flatten().any(|[x, _, _]| x == 95.0));
        assert_eq!(mesh.within([0.0; 3], [50.0; 3]).count(), 0);
    }

    #[test]
    fn vrf_export_matrix_keeps_source_space_visibility() {
        let directory = std::env::temp_dir();
        let path = directory.join("omarcs-vrf-source-space.glb");
        std::fs::write(&path, vrf_style_wall_glb()).expect("write glb");
        let mesh = load_glb(&path).expect("load glb");
        std::fs::remove_file(&path).ok();
        let rows = [row(0.0, [10.0, 0.0, 0.0]), row(90.0, [0.0, 10.0, 0.0])];
        assert_eq!(visible_rows(&rows, &mesh), vec![false, true]);
    }

    fn vrf_style_wall_glb() -> Vec<u8> {
        let positions: [f32; 12] = [
            5.0, -2.0, 14.0, 5.0, 2.0, 14.0, 5.0, 2.0, 114.0, 5.0, -2.0, 114.0,
        ];
        let indices: [u16; 6] = [0, 1, 2, 0, 2, 3];
        let mut bin = Vec::new();
        for value in positions {
            bin.extend_from_slice(&value.to_le_bytes());
        }
        for value in indices {
            bin.extend_from_slice(&value.to_le_bytes());
        }
        let json = format!(
            r#"{{"asset":{{"version":"2.0"}},"scene":0,"scenes":[{{"nodes":[0]}}],"nodes":[{{"mesh":0,"matrix":[3.027916e-09,0,0.025399996,0,0.025399996,3.027916e-09,0,0,0,0.025399996,3.027916e-09,0,0,0,0,1]}}],"meshes":[{{"name":"physics_group_concrete","primitives":[{{"attributes":{{"POSITION":0}},"indices":1}}]}}],"accessors":[{{"bufferView":0,"componentType":5126,"count":4,"type":"VEC3","min":[5.0,-2.0,14.0],"max":[5.0,2.0,114.0]}},{{"bufferView":1,"componentType":5123,"count":6,"type":"SCALAR"}}],"bufferViews":[{{"buffer":0,"byteOffset":0,"byteLength":48}},{{"buffer":0,"byteOffset":48,"byteLength":12}}],"buffers":[{{"byteLength":{}}}]}}"#,
            bin.len()
        );
        glb_bytes(json.into_bytes(), bin)
    }

    fn glb_bytes(mut json: Vec<u8>, mut bin: Vec<u8>) -> Vec<u8> {
        while json.len() % 4 != 0 {
            json.push(b' ');
        }
        while bin.len() % 4 != 0 {
            bin.push(0);
        }
        let total = 12 + 8 + json.len() + 8 + bin.len();
        let mut out = Vec::with_capacity(total);
        out.extend_from_slice(b"glTF");
        out.extend_from_slice(&2u32.to_le_bytes());
        out.extend_from_slice(&(total as u32).to_le_bytes());
        out.extend_from_slice(&(json.len() as u32).to_le_bytes());
        out.extend_from_slice(b"JSON");
        out.extend_from_slice(&json);
        out.extend_from_slice(&(bin.len() as u32).to_le_bytes());
        out.extend_from_slice(b"BIN\0");
        out.extend_from_slice(&bin);
        out
    }

    #[test]
    fn empty_mesh_leaves_line_of_sight_open() {
        let mesh = Mesh::from_triangles(Vec::<[[f32; 3]; 3]>::new());
        let rows = [row(0.0, [10.0, 0.0, 0.0])];
        assert_eq!(visible_rows(&rows, &mesh), vec![true]);
    }

    /// Walls read out of the game must be the ones the exporter gives.
    #[test]
    #[ignore = "needs CS2 and exported geometry"]
    fn walls_are_the_same_either_way() {
        use rayon::prelude::*;

        let maps = cs2_maps_root().expect("CS2");
        let game = maps
            .parent()
            .and_then(|path| path.parent())
            .expect("its folder");
        let install = crate::game::install::Install::new(game.to_owned());
        let maps = [
            "de_cache",
            "de_dust2",
            "de_inferno",
            "de_nuke",
            "de_ancient",
            "de_mirage",
            "de_anubis",
        ];
        maps.par_iter().for_each(|map| {
            let (old, new) = (load_map_mesh(map).unwrap(), install.walls(map).unwrap());
            let count = |mesh: &Mesh| (mesh.triangles.len(), mesh.surfaces.len());
            println!("{map}: {:?} and {:?}", count(&old), count(&new));
            assert_eq!(count(&old), count(&new));
            for ((old, name), (new, known)) in old.surfaces.iter().zip(&new.surfaces) {
                // The exporter does not know them all.
                assert_eq!(old, new);
                assert!(
                    name.eq_ignore_ascii_case(known) || name.starts_with("vrf_unknown_key"),
                    "{name} is not {known}"
                );
            }
            let same = old.triangles.iter().zip(&new.triangles);
            assert!(
                same.clone()
                    .all(|(old, new)| (old.a, old.b, old.c) == (new.a, new.b, new.c))
            );
        });
    }

    #[test]
    fn unknown_map_returns_no_mesh() {
        assert!(load_map_mesh("not-a-map").is_none());
        assert!(load_map_mesh("de_this_map_does_not_exist").is_none());
    }

    #[test]
    #[ignore = "loads the local CS2 physics GLB cache"]
    fn loads_cached_nuke_physics_glb() {
        let mesh = load_map_mesh("de_nuke").expect("cached nuke mesh");
        let rows = [row(0.0, [10.0, 0.0, 0.0])];
        assert_eq!(visible_rows(&rows, &mesh).len(), 1);
    }
}
