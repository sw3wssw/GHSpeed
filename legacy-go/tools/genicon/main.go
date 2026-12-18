// 生成多尺寸 ICO 图标：深色圆角底 + 亮绿上升箭头
package main

import (
	"bytes"
	"encoding/binary"
	"fmt"
	"image"
	"image/color"
	"image/png"
	"math"
	"os"
)

func main() {
	sizes := []int{16, 24, 32, 48, 64, 128, 256}
	var pngs [][]byte
	for _, s := range sizes {
		img := render(s)
		var buf bytes.Buffer
		if err := png.Encode(&buf, img); err != nil {
			panic(err)
		}
		pngs = append(pngs, buf.Bytes())
	}

	out, err := os.Create(os.Args[1])
	if err != nil {
		panic(err)
	}
	defer out.Close()

	// ICO 头
	_ = binary.Write(out, binary.LittleEndian, uint16(0))
	_ = binary.Write(out, binary.LittleEndian, uint16(1))
	_ = binary.Write(out, binary.LittleEndian, uint16(len(sizes)))

	offset := 6 + 16*len(sizes)
	for i, s := range sizes {
		w := byte(s)
		if s >= 256 {
			w = 0
		}
		out.Write([]byte{w, w, 0, 0})
		_ = binary.Write(out, binary.LittleEndian, uint16(1))
		_ = binary.Write(out, binary.LittleEndian, uint16(32))
		_ = binary.Write(out, binary.LittleEndian, uint32(len(pngs[i])))
		_ = binary.Write(out, binary.LittleEndian, uint32(offset))
		offset += len(pngs[i])
	}
	for _, p := range pngs {
		out.Write(p)
	}
	fmt.Println("icon written:", os.Args[1])
}

func render(size int) image.Image {
	img := image.NewRGBA(image.Rect(0, 0, size, size))
	f := float64(size)

	bgTop := color.RGBA{0x12, 0x1B, 0x2A, 0xFF}
	bgBot := color.RGBA{0x07, 0x0C, 0x15, 0xFF}
	accent := color.RGBA{0x3F, 0xB9, 0x50, 0xFF}
	accent2 := color.RGBA{0x2E, 0xA0, 0x43, 0xFF}

	radius := f * 0.22
	for y := 0; y < size; y++ {
		for x := 0; x < size; x++ {
			px := float64(x) + 0.5
			py := float64(y) + 0.5
			if !inRoundRect(px, py, 0, 0, f, f, radius) {
				continue
			}
			t := py / f
			c := lerp(bgTop, bgBot, t)
			img.Set(x, y, c)
		}
	}

	// 向上箭头主体：粗杆 + 三角头
	cx := f * 0.5
	shaftTop := f * 0.46
	shaftBot := f * 0.72
	shaftW := f * 0.085
	for y := int(shaftTop); y < int(shaftBot); y++ {
		for x := int(cx - shaftW); x < int(cx+shaftW); x++ {
			img.Set(x, y, accent)
		}
	}
	// 三角头
	tipY := f * 0.20
	baseYv := f * 0.50
	halfW := f * 0.235
	for y := int(tipY); y < int(baseYv); y++ {
		t := (float64(y) - tipY) / (baseYv - tipY)
		w := halfW * t
		for x := int(cx - w); x < int(cx+w); x++ {
			img.Set(x, y, accent)
		}
	}

	// 底部三条速度线
	lineY := f * 0.79
	for i := 0; i < 3; i++ {
		y := int(lineY) + i*int(math.Max(1, f*0.045))
		x0f := cx - f*0.20 + float64(i)*f*0.035
		x1f := cx + f*0.20 - float64(i)*f*0.035
		h := int(math.Max(1, f*0.021))
		for yy := y; yy < y+h; yy++ {
			for xx := int(x0f); xx < int(x1f); xx++ {
				img.Set(xx, yy, accent2)
			}
		}
	}

	// 外描边
	for y := 0; y < size; y++ {
		for x := 0; x < size; x++ {
			px := float64(x) + 0.5
			py := float64(y) + 0.5
			if inRoundRect(px, py, 0, 0, f, f, radius) &&
				!inRoundRect(px, py, 1.2, 1.2, f-1.2, f-1.2, radius*0.94) {
				img.Set(x, y, color.RGBA{0x30, 0x3D, 0x4B, 0xFF})
			}
		}
	}

	return img
}

func inRoundRect(px, py, x0, y0, x1, y1, r float64) bool {
	if px < x0 || px > x1 || py < y0 || py > y1 {
		return false
	}
	corners := [][2]float64{
		{x0 + r, y0 + r}, {x1 - r, y0 + r},
		{x0 + r, y1 - r}, {x1 - r, y1 - r},
	}
	if px >= x0+r && px <= x1-r {
		return true
	}
	if py >= y0+r && py <= y1-r {
		return true
	}
	for _, c := range corners {
		dx := px - c[0]
		dy := py - c[1]
		if dx*dx+dy*dy <= r*r {
			return true
		}
	}
	return false
}

func lerp(a, b color.RGBA, t float64) color.RGBA {
	return color.RGBA{
		uint8(float64(a.R) + (float64(b.R)-float64(a.R))*t),
		uint8(float64(a.G) + (float64(b.G)-float64(a.G))*t),
		uint8(float64(a.B) + (float64(b.B)-float64(a.B))*t),
		0xFF,
	}
}
