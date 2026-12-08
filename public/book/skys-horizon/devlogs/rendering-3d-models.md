# Rendering 3D models in vanilla Minecraft

For Sky's Horizon I need to include some complex 3d models that are normally impossible to display in vanilla Minecraft. The simplest example is the space planets - (near) perfect spheres - which are impossible to be modeled normally because Minecraft's models only consist of cubes, not triangles.

## Basic Idea 

We can leverage Minecraft's core shaders to read the entire model information from a texture, which holds information such as vertex positions, normals, UVs and even animation data as we'll see later.

The actual vertices are stored in a `.json` model definition, which don't actually represent the final model, but serve as a placeholder or buffer for the actual model to be transformed to. So if a model has 100 vertices, the JSON template contains a few dozen cubes that have at least 100 vertices.

In the shader, the position is decoded for each individual vertex from the texture by shifting around and combining RGBA values to reconstruct the original model. The same happens with the UV as well, so that the texture shows correctly.

Animation data is stored in a similar way, where each vertex position is stacked next the each other frame by frame and is read using the shader's `GameTime` property. This approach is also called _"Morph Target Animation"_.

I unfortunately don't know the original inventor of this approach, but people like Godlander developed tools like [objmc](https://github.com/Godlander/objmc) that consume a 3d model and a texture and output a resourcepack with the encoded texture and model data.

## Pitfalls

This solution works fine for static models or simple models with very little animation data, but the encoded texture size grows exponentially for each vertex and total animation duration.

A much better approach would be to use the model's skeletal rig and only store each bone's animation data. An average model only has a handful of bones, which drastically reduces the animation data at the expense of increased computational cost.