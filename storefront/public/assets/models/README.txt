AD STYLES 3D Studio: model files go in this folder.

  assets/models/avatar.glb                    realistic rigged male avatar, humanoid skeleton, "Idle" clip
  assets/models/garments/<product id>.glb     one garment per product, same armature and bone names as the avatar
  assets/models/manifest.json                 optional: list of garments and colour textures

Product ids: sh-striped sh-black sh-olive sh-linen tee-brooklyn tee-teddy tee-la tee-sand tee-triangle
tee-script tee-bk-varsity tee-emblem tee-sand-print pt-cargo pt-straight pt-chino jn-charcoal jn-blue
sh-leather sh-court sh-street sh-derby

Rules: .glb only, no Draco / meshopt / KTX2, 15 MB per file at most.
Custom properties: "hide" (e.g. torso,arms) hides avatar meshes under a garment, "tint" = 1 on a material
colours it from the product swatch, shape keys size_S ... size_XXL switch with the chosen size.
Full spec: project doc 3d-tryon-asset-spec.

Until these files exist, the studio says the 3D model is not added yet and draws nothing.
