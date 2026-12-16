# Medium: an L-bracket (base + wall fused) with two vertical mounting holes
# in the base and one horizontal hole through the wall.
import sand3d as s3d


def bracket():
    base = s3d.box("base", 50, 30, 5)
    wall = s3d.box("wall", 50, 5, 30)
    s3d.at(wall, y=-12.5)                      # wall on the back edge, z 0..30
    body = s3d.join(base, wall)                # fused, keeps the name "base"
    s3d.hole(body, 6.5, on=[(-15, 5), (15, 5)])   # vertical through-holes in the base
    s3d.hole(body, 8, on=[s3d.Frame((0, -15, 18), (0, 1, 0))])  # through the wall, along +Y
    return s3d.group("bracket", body)