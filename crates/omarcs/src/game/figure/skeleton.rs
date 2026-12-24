//! Bones, and what each of them hangs on.
//!
//! The layout follows ValveResourceFormat (MIT), see
//! web/src/cs2/LICENSE.ValveResourceFormat.

use anyhow::{Context, Result, ensure};

use super::place::Place;
use crate::game::kv3::Kv;

pub struct Bone {
    pub name: String,
    pub parent: Option<usize>,
    pub rest: Place,
}

pub struct Skeleton {
    pub bones: Vec<Bone>,
    /// All bones, none before the one it hangs on.
    order: Vec<usize>,
}

impl Skeleton {
    /// The bones of a model.
    pub fn of_model(data: &Kv) -> Result<Self> {
        let data = data.get("m_modelSkeleton");
        let list = |name| data.get(name).list();
        let (parents, sizes) = (list("m_nParent"), list("m_boneScaleParent"));
        let (places, turns) = (list("m_bonePosParent"), list("m_boneRotParent"));
        let names = list("m_boneName").iter().enumerate();
        Self::new(names.map(|(index, name)| {
            let place = || {
                Some(Place {
                    at: places.get(index)?.floats()?,
                    turn: turns.get(index)?.floats()?,
                    size: sizes.get(index).and_then(Kv::float).unwrap_or(1.0) as f32,
                })
            };
            Ok(Bone {
                name: name.text().to_owned(),
                parent: parents.get(index).and_then(Kv::index),
                rest: place().context("a bone without a place")?,
            })
        }))
    }

    /// The bones that clips are made for.
    pub fn of_clips(data: &Kv) -> Result<Self> {
        let parents = data.get("m_parentIndices").list();
        let places = data.get("m_parentSpaceReferencePose").list();
        let names = data.get("m_boneIDs").list().iter().enumerate();
        Self::new(names.map(|(index, name)| {
            Ok(Bone {
                name: name.text().to_owned(),
                parent: parents.get(index).and_then(Kv::index),
                rest: places
                    .get(index)
                    .and_then(placed)
                    .context("a bone without a place")?,
            })
        }))
    }

    fn new(bones: impl Iterator<Item = Result<Bone>>) -> Result<Self> {
        let bones = bones.collect::<Result<Vec<_>>>()?;
        let mut order = Vec::with_capacity(bones.len());
        let mut known = vec![false; bones.len()];
        loop {
            let before = order.len();
            for (index, bone) in bones.iter().enumerate() {
                if !known[index]
                    && bone
                        .parent
                        .is_none_or(|parent| known.get(parent).is_some_and(|known| *known))
                {
                    known[index] = true;
                    order.push(index);
                }
            }
            if order.len() == before {
                break;
            }
        }
        ensure!(order.len() == bones.len(), "a bone hangs on nothing");
        Ok(Self { bones, order })
    }

    /// All bones, none before the one it hangs on.
    pub fn order(&self) -> &[usize] {
        &self.order
    }

    pub fn rest(&self) -> Vec<Place> {
        self.bones.iter().map(|bone| bone.rest).collect()
    }

    /// Where all bones of a pose are in the end.
    pub fn stand(&self, pose: &[Place]) -> Vec<Place> {
        self.stand_or(pose, |_| None)
    }

    fn stand_or(&self, pose: &[Place], known: impl Fn(usize) -> Option<Place>) -> Vec<Place> {
        let mut all = vec![Place::HOME; self.bones.len()];
        for index in self.order.iter().copied() {
            all[index] = known(index).unwrap_or_else(|| match self.bones[index].parent {
                Some(parent) => pose[index].from(all[parent]),
                None => pose[index],
            });
        }
        all
    }

    /// Which bones have a namesake in another skeleton.
    pub fn matched(&self, other: &Self) -> Vec<Option<usize>> {
        let named = |name: &str| other.bones.iter().rposition(|bone| bone.name == name);
        self.bones.iter().map(|bone| named(&bone.name)).collect()
    }

    /// Puts these bones where their namesakes are in a pose of `other`. Those
    /// without one keep still on the bone they hang on.
    pub fn follow(&self, matched: &[Option<usize>], other: &Self, pose: &[Place]) -> Vec<Place> {
        let theirs = other.stand(pose);
        let all = self.stand_or(&self.rest(), |index| {
            matched[index].map(|other| theirs[other])
        });
        let bones = self.bones.iter().zip(&all);
        bones
            .map(|(bone, place)| match bone.parent {
                Some(parent) => place.seen_from(all[parent]),
                None => *place,
            })
            .collect()
    }
}

/// A place as clips write it: where, perhaps how large, and how turned.
pub fn placed(given: &Kv) -> Option<Place> {
    let (at, size, turn) = if given.list().len() == 7 {
        let [x, y, z, turn @ ..] = given.floats::<7>()?;
        ([x, y, z], 1.0, turn)
    } else {
        let [x, y, z, size, turn @ ..] = given.floats::<8>()?;
        ([x, y, z], size, turn)
    };
    Some(Place { at, turn, size })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn bones(given: &[(&str, Option<usize>, f32)]) -> Result<Skeleton> {
        Skeleton::new(given.iter().map(|(name, parent, x)| {
            Ok(Bone {
                name: (*name).to_owned(),
                parent: *parent,
                rest: Place {
                    at: [*x, 0.0, 0.0],
                    ..Place::HOME
                },
            })
        }))
    }

    #[test]
    fn bones_can_come_before_what_they_hang_on() {
        let skeleton = bones(&[("hand", Some(1), 2.0), ("arm", None, 1.0)]).unwrap();
        assert_eq!(skeleton.stand(&skeleton.rest())[0].at[0], 3.0);
        assert!(bones(&[("a", Some(1), 0.0), ("b", Some(0), 0.0)]).is_err());
        assert!(bones(&[("a", Some(7), 0.0)]).is_err());
    }

    #[test]
    fn a_body_follows_bones_of_the_same_name() {
        let clip = bones(&[("arm", None, 5.0), ("hand", Some(0), 1.0)]).unwrap();
        let body = bones(&[
            ("arm", None, 1.0),
            ("sleeve", Some(0), 0.5),
            ("hand", Some(1), 3.0),
        ])
        .unwrap();
        let pose = body.follow(&body.matched(&clip), &clip, &clip.rest());
        let xs = pose.iter().map(|place| place.at[0]).collect::<Vec<_>>();
        assert_eq!(xs, [5.0, 0.5, 0.5]);
    }
}
