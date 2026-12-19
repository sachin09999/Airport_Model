#include "DetectionPolygon.h"

namespace {

int32_t crossProduct(PolygonVertex a, PolygonVertex b, PolygonVertex c)
{
    return (int32_t(b.x) - a.x) * (int32_t(c.y) - a.y) -
           (int32_t(b.y) - a.y) * (int32_t(c.x) - a.x);
}

bool between(uint16_t value, uint16_t a, uint16_t b)
{
    return (a <= value && value <= b) || (b <= value && value <= a);
}

bool onSegment(PolygonVertex point, PolygonVertex a, PolygonVertex b)
{
    return between(point.x, a.x, b.x) && between(point.y, a.y, b.y);
}

bool oppositeSigns(int32_t a, int32_t b)
{
    return (a < 0 && b > 0) || (a > 0 && b < 0);
}

bool edgesIntersect(PolygonVertex a, PolygonVertex b, PolygonVertex c, PolygonVertex d)
{
    const int32_t abc = crossProduct(a, b, c);
    const int32_t abd = crossProduct(a, b, d);
    const int32_t cda = crossProduct(c, d, a);
    const int32_t cdb = crossProduct(c, d, b);
    return (oppositeSigns(abc, abd) && oppositeSigns(cda, cdb)) ||
           (abc == 0 && onSegment(c, a, b)) ||
           (abd == 0 && onSegment(d, a, b)) ||
           (cda == 0 && onSegment(a, c, d)) ||
           (cdb == 0 && onSegment(b, c, d));
}

// Keep the range of edge positions strictly between the box sides on this
// axis. Edge positions 0 and 1 are the start and end of the segment.
bool clipEdgeToBoxAxis(double start, double end, double lower, double upper,
                       double &entry, double &exit)
{
    const double delta = end - start;
    if (delta == 0.0) {
        return lower < start && start < upper;
    }

    const double nearSide = delta > 0.0 ? lower : upper;
    const double farSide = delta > 0.0 ? upper : lower;
    const double enterAxis = (nearSide - start) / delta;
    const double exitAxis = (farSide - start) / delta;
    if (enterAxis > entry) {
        entry = enterAxis;
    }
    if (exitAxis < exit) {
        exit = exitAxis;
    }
    return entry < exit;
}

} // namespace

bool isValidDetectionPolygon(const DetectionPolygon &polygon)
{
    const size_t count = polygon.count;
    if (count < 3 || count > maxPolygonVertices) {
        return false;
    }

    for (size_t i = 0; i < count; ++i) {
        const PolygonVertex a = polygon.vertices[i];
        if (a.x > polygonCoordinateLimit || a.y > polygonCoordinateLimit) {
            return false;
        }
        for (size_t j = 0; j < i; ++j) {
            const PolygonVertex b = polygon.vertices[j];
            if (a.x == b.x && a.y == b.y) {
                return false;
            }
        }
    }

    int64_t twiceArea = 0;
    for (size_t i = 0; i < count; ++i) {
        const PolygonVertex a = polygon.vertices[i];
        const PolygonVertex b = polygon.vertices[(i + 1) % count];
        twiceArea += int64_t(a.x) * b.y - int64_t(a.y) * b.x;

        for (size_t j = i + 2; j < count; ++j) {
            const size_t next = (j + 1) % count;
            if (next != i && edgesIntersect(a, b, polygon.vertices[j], polygon.vertices[next])) {
                return false;
            }
        }
    }
    return twiceArea != 0;
}

bool isBoxInsideDetectionPolygon(const DetectionPolygon &polygon, double left, double top,
                                 double right, double bottom)
{
    if (!(0.0 <= left && left < right && right <= 1.0 &&
          0.0 <= top && top < bottom && bottom <= 1.0)) {
        return false;
    }

    const double centerX = (left + right) * 0.5;
    const double centerY = (top + bottom) * 0.5;
    bool inside = false;
    for (size_t i = 0; i < polygon.count; ++i) {
        const PolygonVertex a = polygon.vertices[i];
        const PolygonVertex b = polygon.vertices[(i + 1) % polygon.count];
        const double ax = normalizedCoordinate(a.x);
        const double ay = normalizedCoordinate(a.y);
        const double bx = normalizedCoordinate(b.x);
        const double by = normalizedCoordinate(b.y);

        // Reject an edge entering the box, including an inward notch between
        // two corners. Edges merely touching the box are allowed.
        double entry = 0.0;
        double exit = 1.0;
        if (clipEdgeToBoxAxis(ax, bx, left, right, entry, exit) &&
            clipEdgeToBoxAxis(ay, by, top, bottom, entry, exit)) {
            return false;
        }

        // With no edge entering the box, its center determines containment.
        if ((ay > centerY) != (by > centerY) &&
            centerX < ax + (centerY - ay) * (bx - ax) / (by - ay)) {
            inside = !inside;
        }
    }
    return inside;
}

