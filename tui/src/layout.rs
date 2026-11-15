//! The split tree of one tab.

use ratatui::layout::Rect;

use crate::server::PaneId;

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Dir {
    /// New pane to the right.
    Right,
    /// New pane below.
    Down,
}

#[derive(Debug, PartialEq)]
pub enum Node {
    Leaf(PaneId),
    Split { dir: Dir, ratio: f32, a: Box<Node>, b: Box<Node> },
}

fn split_rect(area: Rect, dir: Dir, ratio: f32) -> (Rect, Rect) {
    match dir {
        Dir::Right => {
            let w = ((area.width as f32 * ratio).round() as u16).clamp(1, area.width.saturating_sub(1).max(1));
            (Rect { width: w, ..area }, Rect { x: area.x + w, width: area.width - w, ..area })
        }
        Dir::Down => {
            let h = ((area.height as f32 * ratio).round() as u16).clamp(1, area.height.saturating_sub(1).max(1));
            (Rect { height: h, ..area }, Rect { y: area.y + h, height: area.height - h, ..area })
        }
    }
}

impl Node {
    pub fn rects(&self, area: Rect, out: &mut Vec<(PaneId, Rect)>) {
        match self {
            Node::Leaf(id) => out.push((*id, area)),
            Node::Split { dir, ratio, a, b } => {
                let (ra, rb) = split_rect(area, *dir, *ratio);
                a.rects(ra, out);
                b.rects(rb, out);
            }
        }
    }

    pub fn panes(&self) -> Vec<PaneId> {
        let mut out = Vec::new();
        self.rects(Rect::new(0, 0, 100, 100), &mut out);
        out.into_iter().map(|(id, _)| id).collect()
    }

    /// Puts `new` beside `target`; false when `target` is not in this tree.
    pub fn split(&mut self, target: PaneId, new: PaneId, dir: Dir) -> bool {
        match self {
            Node::Leaf(id) if *id == target => {
                *self = Node::Split { dir, ratio: 0.5, a: Box::new(Node::Leaf(target)), b: Box::new(Node::Leaf(new)) };
                true
            }
            Node::Leaf(_) => false,
            Node::Split { a, b, .. } => a.split(target, new, dir) || b.split(target, new, dir),
        }
    }

    /// The tree without `target`; None when nothing is left.
    pub fn remove(self, target: PaneId) -> Option<Node> {
        match self {
            Node::Leaf(id) if id == target => None,
            leaf @ Node::Leaf(_) => Some(leaf),
            Node::Split { dir, ratio, a, b } => match (a.remove(target), b.remove(target)) {
                (Some(a), Some(b)) => Some(Node::Split { dir, ratio, a: Box::new(a), b: Box::new(b) }),
                (Some(n), None) | (None, Some(n)) => Some(n),
                (None, None) => None,
            },
        }
    }

    /// Exchanges the places of `x` and `y`. With only one of them in the tree, the other
    /// takes its place (a pane replaced by a new one).
    pub fn swap(&mut self, x: PaneId, y: PaneId) {
        match self {
            Node::Leaf(id) if *id == x => *id = y,
            Node::Leaf(id) if *id == y => *id = x,
            Node::Leaf(_) => {}
            Node::Split { a, b, .. } => {
                a.swap(x, y);
                b.swap(x, y);
            }
        }
    }

    /// Takes `target` out and puts it on one edge of the whole tree, across its full width
    /// or height. False when nothing changes: it is alone, or already spans that edge by itself.
    pub fn move_to_edge(&mut self, target: PaneId, toward: Toward) -> bool {
        let (dir, first) = match toward {
            Toward::Left => (Dir::Right, true),
            Toward::Right => (Dir::Right, false),
            Toward::Up => (Dir::Down, true),
            Toward::Down => (Dir::Down, false),
        };
        if let Node::Split { dir: d, a, b, .. } = self
            && *d == dir
            && matches!(if first { a.as_ref() } else { b.as_ref() }, Node::Leaf(id) if *id == target)
        {
            return false;
        }
        if !self.contains(target) {
            return false;
        }
        let tree = std::mem::replace(self, Node::Leaf(target));
        let Some(rest) = tree.remove(target) else { return false };
        let (a, b) = if first { (Node::Leaf(target), rest) } else { (rest, Node::Leaf(target)) };
        *self = Node::Split { dir, ratio: 0.5, a: Box::new(a), b: Box::new(b) };
        true
    }

    /// Moves `target` one step toward a side: it changes places with the pane there, and with
    /// none there it goes to that edge. False when nothing changes.
    pub fn move_toward(&mut self, target: PaneId, toward: Toward) -> bool {
        // Laid out on a large area so rounding cannot make neighbors look apart.
        let mut rects = Vec::new();
        self.rects(Rect::new(0, 0, 1000, 1000), &mut rects);
        if rects.len() < 2 || !rects.iter().any(|(id, _)| *id == target) {
            return false;
        }
        match neighbor(&rects, target, toward) {
            Some(other) => {
                self.swap(target, other);
                true
            }
            None => self.move_to_edge(target, toward),
        }
    }

    fn contains(&self, target: PaneId) -> bool {
        match self {
            Node::Leaf(id) => *id == target,
            Node::Split { a, b, .. } => a.contains(target) || b.contains(target),
        }
    }

    /// Moves the nearest split along `dir` that holds `target`; `grow` widens the side `target` is on.
    pub fn resize(&mut self, target: PaneId, dir: Dir, grow: bool) -> bool {
        let Node::Split { dir: d, ratio, a, b } = self else { return false };
        let in_a = a.contains(target);
        let child = if in_a { a.as_mut() } else { b.as_mut() };
        if child.resize(target, dir, grow) {
            return true;
        }
        if *d != dir || !(in_a || b.contains(target)) {
            return false;
        }
        let step = if grow == in_a { 0.05 } else { -0.05 };
        *ratio = (*ratio + step).clamp(0.1, 0.9);
        true
    }
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Toward {
    Left,
    Right,
    Up,
    Down,
}

/// The pane next to `from` in the given direction, preferring the one most in line with it.
pub fn neighbor(rects: &[(PaneId, Rect)], from: PaneId, toward: Toward) -> Option<PaneId> {
    let (_, f) = rects.iter().find(|(id, _)| *id == from)?;
    let overlap = |a0: u16, a1: u16, b0: u16, b1: u16| a1.min(b1).saturating_sub(a0.max(b0));
    rects
        .iter()
        .filter(|(id, _)| *id != from)
        .filter_map(|(id, r)| {
            let (gap, shared) = match toward {
                Toward::Left if r.right() <= f.x => (f.x - r.right(), overlap(f.y, f.bottom(), r.y, r.bottom())),
                Toward::Right if r.x >= f.right() => (r.x - f.right(), overlap(f.y, f.bottom(), r.y, r.bottom())),
                Toward::Up if r.bottom() <= f.y => (f.y - r.bottom(), overlap(f.x, f.right(), r.x, r.right())),
                Toward::Down if r.y >= f.bottom() => (r.y - f.bottom(), overlap(f.x, f.right(), r.x, r.right())),
                _ => return None,
            };
            (shared > 0).then_some((gap, std::cmp::Reverse(shared), *id))
        })
        .min()
        .map(|(_, _, id)| id)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn leaf(id: PaneId) -> Box<Node> {
        Box::new(Node::Leaf(id))
    }

    fn split(dir: Dir, a: Node, b: Node) -> Node {
        Node::Split { dir, ratio: 0.5, a: Box::new(a), b: Box::new(b) }
    }

    /// 1 | (2 over 3)
    fn three() -> Node {
        Node::Split { dir: Dir::Right, ratio: 0.5, a: leaf(1), b: Box::new(split(Dir::Down, Node::Leaf(2), Node::Leaf(3))) }
    }

    #[test]
    fn swap_exchanges_two_leaves() {
        let mut t = three();
        t.swap(1, 3);
        assert_eq!(t, Node::Split { dir: Dir::Right, ratio: 0.5, a: leaf(3), b: Box::new(split(Dir::Down, Node::Leaf(2), Node::Leaf(1))) });
    }

    #[test]
    fn swap_with_a_pane_outside_replaces_it() {
        let mut t = three();
        t.swap(2, 9);
        assert_eq!(t.panes(), vec![1, 9, 3]);
    }

    #[test]
    fn move_toward_a_neighbor_swaps() {
        let mut t = three();
        assert!(t.move_toward(3, Toward::Up));
        assert_eq!(t.panes(), vec![1, 3, 2]);
        assert!(t.move_toward(3, Toward::Left));
        assert_eq!(t.panes(), vec![3, 1, 2]);
    }

    #[test]
    fn move_without_a_neighbor_goes_to_the_edge() {
        // 2 has nothing above it: it goes across the top of the whole tab.
        let mut t = three();
        assert!(t.move_toward(2, Toward::Up));
        assert_eq!(t, split(Dir::Down, Node::Leaf(2), split(Dir::Right, Node::Leaf(1), Node::Leaf(3))));
        // 3 has nothing to its right: it takes the right edge, full height.
        let mut t = three();
        assert!(t.move_toward(3, Toward::Right));
        assert_eq!(t, split(Dir::Right, split(Dir::Right, Node::Leaf(1), Node::Leaf(2)), Node::Leaf(3)));
    }

    #[test]
    fn move_to_an_edge_it_already_spans_does_nothing() {
        let mut t = three();
        assert!(!t.move_toward(1, Toward::Left));
        assert!(!t.move_to_edge(1, Toward::Left));
        assert_eq!(t, three());
        let mut t = split(Dir::Down, Node::Leaf(1), Node::Leaf(2));
        assert!(!t.move_toward(2, Toward::Down));
        assert_eq!(t, split(Dir::Down, Node::Leaf(1), Node::Leaf(2)));
    }

    #[test]
    fn a_lone_or_missing_pane_does_not_move() {
        let mut t = Node::Leaf(1);
        assert!(!t.move_toward(1, Toward::Left));
        assert!(!t.move_to_edge(1, Toward::Left));
        assert_eq!(t, Node::Leaf(1));
        let mut t = three();
        assert!(!t.move_toward(7, Toward::Up));
        assert!(!t.move_to_edge(7, Toward::Up));
        assert_eq!(t, three());
    }
}
