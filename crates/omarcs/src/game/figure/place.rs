//! Where a bone is: moved, turned and sized as seen from the bone it hangs on.

pub type Turn = [f32; 4];

/// The game measures in inches with Z up, the browser in metres with Y up.
pub const METRES: f32 = 0.0254;
pub const UPRIGHT: Turn = [-0.5, -0.5, -0.5, 0.5];

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Place {
    pub at: [f32; 3],
    pub turn: Turn,
    pub size: f32,
}

/// Turns by `second` first and then by `first`.
pub fn joined([ax, ay, az, aw]: Turn, [bx, by, bz, bw]: Turn) -> Turn {
    [
        aw * bx + ax * bw + ay * bz - az * by,
        aw * by - ax * bz + ay * bw + az * bx,
        aw * bz + ax * by - ay * bx + az * bw,
        aw * bw - ax * bx - ay * by - az * bz,
    ]
}

pub fn undone([x, y, z, w]: Turn) -> Turn {
    [-x, -y, -z, w]
}

pub fn turned([qx, qy, qz, w]: Turn, [x, y, z]: [f32; 3]) -> [f32; 3] {
    let [tx, ty, tz] = [
        2.0 * (qy * z - qz * y),
        2.0 * (qz * x - qx * z),
        2.0 * (qx * y - qy * x),
    ];
    [
        x + w * tx + qy * tz - qz * ty,
        y + w * ty + qz * tx - qx * tz,
        z + w * tz + qx * ty - qy * tx,
    ]
}

fn whole(turn: Turn) -> Turn {
    let length = turn.iter().map(|part| part * part).sum::<f32>().sqrt();
    if length > 0.0 {
        turn.map(|part| part / length)
    } else {
        [0.0, 0.0, 0.0, 1.0]
    }
}

impl Place {
    pub const HOME: Self = Self {
        at: [0.0; 3],
        turn: [0.0, 0.0, 0.0, 1.0],
        size: 1.0,
    };

    /// The same place as seen from what `parent` is seen from.
    pub fn from(self, parent: Self) -> Self {
        let at = turned(parent.turn, self.at.map(|part| part * parent.size));
        Self {
            at: std::array::from_fn(|axis| parent.at[axis] + at[axis]),
            turn: whole(joined(parent.turn, self.turn)),
            size: self.size * parent.size,
        }
    }

    /// The same place as seen from `parent`, both seen from the same.
    pub fn seen_from(self, parent: Self) -> Self {
        let back = undone(parent.turn);
        let size = if parent.size == 0.0 {
            0.0
        } else {
            1.0 / parent.size
        };
        let away = std::array::from_fn(|axis| self.at[axis] - parent.at[axis]);
        Self {
            at: turned(back, away).map(|part| part * size),
            turn: whole(joined(back, self.turn)),
            size: self.size * size,
        }
    }

    /// Moved by a difference, the way the game adds clips to a pose.
    pub fn plus(self, change: Self) -> Self {
        Self {
            at: std::array::from_fn(|axis| self.at[axis] + change.at[axis]),
            turn: joined(self.turn, change.turn),
            size: self.size + change.size,
        }
    }

    /// The difference that makes this out of `rest`.
    pub fn minus(self, rest: Self) -> Self {
        Self {
            at: std::array::from_fn(|axis| self.at[axis] - rest.at[axis]),
            turn: joined(undone(rest.turn), self.turn),
            size: 1.0,
        }
    }

    /// As the browser counts. Only the bones that hang on nothing have to be
    /// turned: the rest turn with them.
    pub fn metric(self, first: bool) -> Self {
        let at = self.at.map(|part| part * METRES);
        if first {
            Self {
                at: turned(UPRIGHT, at),
                turn: joined(UPRIGHT, self.turn),
                ..self
            }
        } else {
            Self { at, ..self }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn close(a: Place, b: Place) {
        let parts = |place: Place| [&place.at[..], &place.turn[..], &[place.size]].concat();
        for (a, b) in parts(a).into_iter().zip(parts(b)) {
            assert!((a - b).abs() < 1e-5, "{a} is not {b}");
        }
    }

    #[test]
    fn a_place_survives_going_there_and_back() {
        let parent = Place {
            at: [3.0, -2.0, 7.0],
            turn: whole([0.3, -0.4, 0.1, 0.8]),
            size: 1.5,
        };
        let child = Place {
            at: [1.0, 4.0, -2.0],
            turn: whole([-0.2, 0.5, 0.6, 0.4]),
            size: 0.5,
        };
        close(child.from(parent).seen_from(parent), child);
        let added = parent.plus(Place { size: 0.0, ..child });
        close(added.minus(parent), Place { size: 1.0, ..child });
    }

    #[test]
    fn up_in_the_game_is_up_in_the_browser() {
        let up = turned(UPRIGHT, [0.0, 0.0, 1.0]);
        close(
            Place {
                at: up,
                ..Place::HOME
            },
            Place {
                at: [0.0, 1.0, 0.0],
                ..Place::HOME
            },
        );
    }
}
