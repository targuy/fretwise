# Visual verification

- Generated with built-in imagegen using this batch's original HeadRush contact sheet and existing Valeton-style atlas as style reference.
- 24 distinct subjects, six columns and four rows, preserved row-major order.
- PNG 1536 x 1024, RGBA. Real transparent pixels verified; the tool preview exposes hidden RGB background colors.
- Distinct original silhouettes, body colors, control arrangements and grille designs are recognizable. Tiny generated control labels are illustrative, not authoritative device parameters.
- Requested 65% cell sizing was not strictly followed. Crop with transparent component bounds rather than assuming identical subject extents.
- SuperClone rack in row 2 column 2 is wider than its nominal cell; keep its full silhouette when extracting.
