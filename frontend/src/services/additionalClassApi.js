import API from "./api";

export const additionalClassAPI = {
  getAll: () => API.get("/api/additional-classes"),
  getById: (id) => API.get(`/api/additional-classes/${id}`),
  create: (data) => API.post("/api/additional-classes", data),
  createMany: (data) => API.post("/api/additional-classes/bulk", data),
  update: (id, data) => API.put(`/api/additional-classes/${id}`, data),
  delete: (id) => API.delete(`/api/additional-classes/${id}`),
  checkAvailability: (params) => API.post("/api/additional-classes/check-availability", params),
  getBySection: (sectionId) => API.get(`/api/additional-classes/section/${sectionId}`),
  getByFaculty: (facultyId) => API.get(`/api/additional-classes/faculty/${facultyId}`),
  updateStatus: (id, status) => API.patch(`/api/additional-classes/${id}/status`, { status }),
};

export default additionalClassAPI;
